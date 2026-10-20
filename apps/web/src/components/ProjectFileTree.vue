<template>
  <div class="pft">
    <el-input v-model="filterKw" size="small" placeholder="过滤已加载节点" clearable class="filter" />
    <!-- 懒加载树（fgv100 有 1.5 万文件，必须按目录逐层拉 /tree，不能一次全量）；
         行点击统一导航到 /browse（文件进文件视图、目录进目录视图），展开只走行首箭头
         （expand-on-click-node=false，否则点目录行既导航又展开，两个页面行为不一致）。
         滚动容器只包树不包过滤框：限高放在组件内，页面层不再叠第二层滚动 -->
    <div class="tree-scroll">
      <el-tree
        ref="treeRef"
        class="tree"
        lazy
        :load="loadNode"
        :props="{ label: 'name', isLeaf: 'leaf' }"
        node-key="path"
        highlight-current
        :filter-node-method="filterNode"
        :expand-on-click-node="false"
        @node-click="onNodeClick"
      >
        <!-- 行首图标（GitHub 文件列表同款：蓝色文件夹 / 灰色文档），与另两处自绘树共用 TreeIcon -->
        <template #default="{ data }">
          <span class="node-label">
            <TreeIcon :kind="data.leaf ? 'file' : 'dir'" />
            <span>{{ data.name }}</span>
          </span>
        </template>
      </el-tree>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, type TreeResp } from '../api';
import TreeIcon from './TreeIcon.vue';

/**
 * 项目文件树（懒加载 el-tree）：文件浏览页左侧与项目详情页共用的「左侧文件列表」。
 * 抽自 BrowseView（原树内联在页面里，详情页复用不了）；项目定位一律由 props 给齐，
 * 组件自己不查 /projects 列表。
 */
const props = defineProps<{
  projectId: number;
  productSlug: string;
  projectSlug: string;
}>();

/** 树节点数据（节点类型即 el-tree 的 data；导出供浏览页定位返回值消费） */
export interface TreeNode { name: string; path: string; leaf: boolean; size?: number }

/** el-tree 节点实例的最小结构（不引 Element Plus 内部类型）：懒加载展开需要 loaded/expand。
 *  注意 element-plus 2.14.5 的 model Node 没有 $el（DOM 行要按 data-key 另查）。 */
interface TreeNodeInstance {
  loaded: boolean;
  expanded: boolean;
  data: TreeNode;
  expand(callback?: () => void): void;
}

const router = useRouter();
const treeRef = ref<{
  filter: (kw: string) => void;
  getNode: (key: string) => TreeNodeInstance | null;
  setCurrentKey: (key: string) => void;
  /** 组件根元素（.el-tree）：定位后按 data-key 查真实行 DOM 并滚动 */
  $el?: HTMLElement;
} | null>(null);
const filterKw = ref('');

/** 目录树关键字过滤——只作用于已加载节点（懒加载下未拉取的层不可见） */
watch(filterKw, (kw) => treeRef.value?.filter(kw));

function filterNode(kw: string, data: TreeNode): boolean {
  if (!kw) return true;
  return data.name.toLowerCase().includes(kw.toLowerCase());
}

/** el-tree 懒加载：level 0 = 根层；目录在前由后端保证 */
async function loadNode(node: { level: number; data?: TreeNode }, resolve: (children: TreeNode[]) => void): Promise<void> {
  const parent = node.level === 0 ? '' : node.data!.path;
  const r = await api.get<TreeResp>(`/projects/${props.projectId}/tree`, { params: { path: parent } });
  resolve([
    ...r.data.dirs.map((d): TreeNode => ({ name: d, path: parent ? `${parent}/${d}` : d, leaf: false })),
    ...r.data.files.map((f): TreeNode => ({ name: f.name, path: parent ? `${parent}/${f.name}` : f.name, leaf: true, size: f.size })),
  ]);
}

/** 行点击 → /browse/<product>/<project>/<path>：文件与目录都导航（目录由浏览页分流到目录视图，
 *  项目详情页与浏览页行为一致）；目录的展开/收起只由行首展开箭头触发 */
function onNodeClick(data: TreeNode): void {
  void router.push({ path: `/browse/${props.productSlug}/${props.projectSlug}/${data.path}` });
}

/**
 * 等待根层出现目标节点：首轮 nextTick 后检查，未出现再约 10 次 × 50ms 短重试
 * （根层 /tree 请求在飞时 locate 会被路由 watch 早于数据到达调用）。异常一律按未命中。
 */
async function waitForNode(key: string): Promise<boolean> {
  try {
    await nextTick();
    for (let attempt = 0; attempt < 10; attempt++) {
      if (attempt > 0) await new Promise<void>((resolve) => setTimeout(resolve, 50));
      if (treeRef.value?.getNode(key)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** 单次懒加载展开的最长等待（loadData 失败 reject 不回调、节点正 loading 时回调也可能不触发） */
const EXPAND_TIMEOUT_MS = 3000;

/**
 * 等待节点展开完成：expand 回调可能永不触发（/tree 请求失败或节点已在 loading），
 * 超时按完成处理，绝不让 locate 永久挂起；超时后由调用方继续用 getNode 判定成败。
 */
function waitForExpand(node: TreeNodeInstance): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, EXPAND_TIMEOUT_MS);
    try {
      node.expand(done);
    } catch {
      done();
    }
  });
}

/**
 * 按项目相对路径定位树节点（懒加载下逐级展开父目录，再选中并滚入视野）。
 * 直达深层文件（/browse/:slugs/*path、History 跳转）时由浏览页调用；任何失败都返回
 * null，不向调用方抛出。返回节点数据供调用方按 leaf 做文件/目录分流。
 */
async function locate(path: string): Promise<TreeNode | null> {
  try {
    if (!path) return null;
    // 过滤会把不匹配节点 display:none 隐藏，定位前先清空（空串不触发 watch 也无需）
    filterKw.value = '';
    const segments = path.split('/').filter(Boolean);
    if (!segments.length) return null;
    // 根层节点要等 /tree 根请求回来
    if (!(await waitForNode(segments[0]))) return null;
    // 逐级展开目标之前的所有父目录（前缀累积；未加载的等展开回调，已加载的直接展开）
    for (let i = 1; i < segments.length; i++) {
      const prefix = segments.slice(0, i).join('/');
      const node = treeRef.value?.getNode(prefix);
      if (!node) return null;
      if (!node.loaded) {
        await waitForExpand(node);
      } else if (!node.expanded) {
        node.expand();
      }
    }
    const target = treeRef.value?.getNode(path);
    if (!target) return null;
    // 目标本身是目录时也展开（Task 3 按 leaf 分流到目录视图）
    if (!target.data.leaf && !target.expanded) {
      if (!target.loaded) {
        await waitForExpand(target);
      } else {
        target.expand();
      }
    }
    treeRef.value?.setCurrentKey(path);
    // 懒加载 Node 实例没有 $el：等本轮 DOM 更新后按 data-key（= node-key 路径）找行再滚动
    await nextTick();
    const rootEl = treeRef.value?.$el;
    const rowEl = Array.from(rootEl?.querySelectorAll<HTMLElement>('[data-key]') ?? [])
      .find((el) => el.dataset.key === path);
    rowEl?.scrollIntoView({ block: 'nearest' });
    return target.data;
  } catch {
    return null;
  }
}

defineExpose({ locate });
</script>

<style scoped>
.pft { min-width: 0; }
.filter { margin-bottom: var(--kb-space-1); }
/* 树自身限高内滚（与 .pane / DiffViewer 同口径 70vh）：目录展开只滚这一层，页面高度不随树增长 */
.tree-scroll { max-height: 70vh; overflow-y: auto; }
.node-label { display: inline-flex; align-items: center; gap: 6px; }
</style>
