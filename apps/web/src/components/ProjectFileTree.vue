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

<script lang="ts">
/** 树节点数据（节点类型即 el-tree 的 data；导出供浏览页定位返回值消费） */
export interface TreeNode { name: string; path: string; leaf: boolean; size?: number }

/**
 * 项目相对路径规范化（全链路唯一坐标系）：去掉首尾斜杠、丢弃空段。
 * 路由参数（可能带尾斜杠/双斜杠）、树节点 node-key、目录条目 path 一律用它，
 * 保证 getNode / data-key 匹配与 /tree、/file 的 path 参数同形。
 */
export function normalizeProjectPath(raw: string): string {
  return raw.split('/').filter(Boolean).join('/');
}
</script>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, type TreeResp } from '../api';
import TreeIcon from './TreeIcon.vue';

/**
 * 项目文件树（懒加载 el-tree）：文件浏览页左侧与项目详情页共用的「左侧文件列表」。
 * 抽自 BrowseView（原树内联在页面里，详情页复用不了）；项目定位一律由 props 给齐，
 * 组件自己不查 /projects 列表。
 *
 * DOM 假设基于 element-plus 2.14.x（model Node 无 $el、data-key 落在 .el-tree-node、
 * collapse-transition 动画期间用 inline max-height）；升级 element-plus 时必须复核
 * locate 的滚动实现（findRow / rowContentEl / hasRunningExpandTransition）。
 */
const props = defineProps<{
  projectId: number;
  productSlug: string;
  projectSlug: string;
}>();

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
  const parent = node.level === 0 ? '' : normalizeProjectPath(node.data!.path);
  try {
    const r = await api.get<TreeResp>(`/projects/${props.projectId}/tree`, { params: { path: parent } });
    resolve([
      ...r.data.dirs.map((d): TreeNode => ({ name: d, path: normalizeProjectPath(parent ? `${parent}/${d}` : d), leaf: false })),
      ...r.data.files.map((f): TreeNode => ({ name: f.name, path: normalizeProjectPath(parent ? `${parent}/${f.name}` : f.name), leaf: true, size: f.size })),
    ]);
  } catch {
    // 请求失败按空目录收口：节点不再永久 loading，也不会留下 unhandled rejection
    // （el-tree 的 loadData 只消费 resolve 回调，async 函数抛出的 rejection 没人接）
    resolve([]);
  }
}

/** 行点击 → /browse/<product>/<project>/<path>：文件与目录都导航（目录由浏览页分流到目录视图，
 *  项目详情页与浏览页行为一致）；目录的展开/收起只由行首展开箭头触发 */
function onNodeClick(data: TreeNode): void {
  void router.push({ path: `/browse/${props.productSlug}/${props.projectSlug}/${data.path}` });
}

/** 定位等待的采样间隔（毫秒）：比一帧（16ms）粗，能分辨「还在长」与「不再变化」 */
const POLL_INTERVAL_MS = 50;

/** 睡眠助手：所有有界等待统一走它（不阻塞事件循环） */
function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * 根层等待预算（毫秒）：根层 /tree 请求随树挂载才发出，冷启动/慢后端远超原先的 ~450ms；
 * 预算与其它等待同量级（有界），超时按未命中处理（locate 绝不挂起）。
 */
const ROOT_NODE_TIMEOUT_MS = 2500;

/**
 * 等待根层出现目标节点（有界）：首轮 nextTick 后检查，之后每 50ms 重试到预算用尽；
 * isStale 为真（已有更新的 locate 入口）时立即结束，不再为过期定位空转。
 * 异常一律按未命中。
 */
async function waitForNode(key: string, isStale: () => boolean): Promise<boolean> {
  try {
    await nextTick();
    const deadline = Date.now() + ROOT_NODE_TIMEOUT_MS;
    for (;;) {
      if (isStale()) return false;
      if (treeRef.value?.getNode(key)) return true;
      if (Date.now() >= deadline) return false;
      await sleep(POLL_INTERVAL_MS);
    }
  } catch {
    return false;
  }
}

/** 单次懒加载展开的最长等待（loadData 失败 reject 不回调、节点正 loading 时回调也可能不触发） */
const EXPAND_TIMEOUT_MS = 3000;

/** 目标行 DOM 出现的最长等待（毫秒）：行是 v-show 渲染，展开后还要等一次重渲染才挂上 */
const ROW_RENDER_TIMEOUT_MS = 1000;

/**
 * 展开动画稳定等待的上限（毫秒）：el-collapse-transition 动画 .3s，超时按现状继续（不挂起）。
 */
const TREE_SETTLE_TIMEOUT_MS = 3000;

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
 * 按 data-key（= node-key 路径）在树的 DOM 里找目标行：懒加载 Node 实例没有 $el
 * （element-plus 2.14.5），只能查真实 DOM 行。
 */
function findRow(rootEl: HTMLElement | undefined, path: string): HTMLElement | null {
  return (
    Array.from(rootEl?.querySelectorAll<HTMLElement>('[data-key]') ?? []).find(
      (el) => el.dataset.key === path,
    ) ?? null
  );
}

/**
 * 等目标行 DOM 出现（有界）：行是渲染出来的，展开后还要等一次重渲染才挂上；
 * 超时按「没找到」处理，locate 仍返回节点数据（调用方照样按 leaf 分流）。
 */
async function waitForRowRendered(rootEl: HTMLElement, path: string): Promise<boolean> {
  const deadline = Date.now() + ROW_RENDER_TIMEOUT_MS;
  for (;;) {
    if (findRow(rootEl, path)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(POLL_INTERVAL_MS);
  }
}

/**
 * 行的可见内容条（.el-tree-node__content）：data-key 落在 .el-tree-node 整棵子树上，
 * 目录行的矩形包含整棵子树，拿它算滚动位置会滚到子树底部——量几何一律用内容条。
 */
function rowContentEl(rowEl: HTMLElement): HTMLElement {
  return rowEl.querySelector<HTMLElement>(':scope > .el-tree-node__content') ?? rowEl;
}

/**
 * 目标行的祖先层里是否有正在播放的展开动画：el-tree 的子层容器被 el-collapse-transition
 * 用 inline max-height 撑高（动画期间带 inline max-height，结束后被清空）。
 * 只看祖先链：无关分支的动画不该拖住本次定位。
 */
function hasRunningExpandTransition(rowEl: HTMLElement, rootEl: HTMLElement): boolean {
  let el: HTMLElement | null = rowEl.parentElement;
  while (el && el !== rootEl) {
    if (el.classList.contains('el-tree-node__children') && el.style.maxHeight !== '') return true;
    el = el.parentElement;
  }
  return false;
}

/** 目标行在滚动容器内容坐标系里的位置（容器无边框内边距，rect 差值即内容偏移） */
function rowOffsetInScroll(rowEl: HTMLElement, scrollEl: HTMLElement): number {
  const content = rowContentEl(rowEl);
  return (
    content.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop
  );
}

/**
 * 等树层展开稳定（有界，超时兜底）：
 * el-tree 的子层容器在 el-collapse-transition 动画期间用 max-height 撑高（.3s），
 * 动画没结束时容器可滚动高度还没长出来，此时滚动会被钳到 0（目标行滚不进视野）。
 * 判据（同时满足才算稳）：祖先层没有正在播放的展开动画 + 容器 scrollHeight 与目标行位置
 * 连续两次采样都不再变化。超时按现状继续（locate 绝不挂起）。
 */
async function waitForTreeSettled(
  rootEl: HTMLElement,
  scrollEl: HTMLElement,
  path: string,
): Promise<void> {
  const deadline = Date.now() + TREE_SETTLE_TIMEOUT_MS;
  let rowEl = findRow(rootEl, path);
  if (!rowEl) return;
  let lastHeight = scrollEl.scrollHeight;
  let lastRowTop = rowOffsetInScroll(rowEl, scrollEl);
  let stable = 0;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    // 行节点理论上按 key 复用；真被重挂（isConnected=false）才重新查一次（不全树扫）
    if (!rowEl.isConnected) {
      rowEl = findRow(rootEl, path);
      if (!rowEl) return;
    }
    const height = scrollEl.scrollHeight;
    const rowTop = rowOffsetInScroll(rowEl, scrollEl);
    if (height === lastHeight && rowTop === lastRowTop) {
      stable += 1;
      if (stable >= 2 && !hasRunningExpandTransition(rowEl, rootEl)) return;
    } else {
      stable = 0;
      lastHeight = height;
      lastRowTop = rowTop;
    }
  }
}

/**
 * 把目标行滚进树容器的可视区：直接设容器 scrollTop（确定性，且不会连带滚动页面窗口）；
 * 找不到滚动容器时退回 scrollIntoView。
 */
function scrollRowIntoView(rowEl: HTMLElement, scrollEl: HTMLElement | null): void {
  if (!scrollEl) {
    rowEl.scrollIntoView({ block: 'nearest' });
    return;
  }
  const content = rowContentEl(rowEl);
  const box = scrollEl.getBoundingClientRect();
  const row = content.getBoundingClientRect();
  const viewTop = scrollEl.scrollTop;
  const viewBottom = viewTop + box.height;
  const rowTop = row.top - box.top + viewTop;
  const rowBottom = rowTop + row.height;
  let next = viewTop;
  if (rowBottom > viewBottom) next = rowBottom - box.height;
  else if (rowTop < viewTop) next = rowTop;
  scrollEl.scrollTop = next;
}

/**
 * 定位序号：每次 locate 入口自增；每个 await 之后检查 mySeq === locateSeq，
 * 过期定位立即返回 null，不再 setCurrentKey / 滚动 / 继续展开（快速切换路径时
 * 后完成的旧定位不会覆盖新路由的高亮与视野）。
 */
let locateSeq = 0;

/**
 * 按项目相对路径定位树节点（懒加载下逐级展开父目录，再选中并滚入视野）。
 * 直达深层文件（/browse/:slugs/*path、History 跳转）时由浏览页调用；任何失败都返回
 * null，不向调用方抛出。路径先规范化（去首尾斜杠/空段）再与 node-key 对齐。
 * 返回节点数据供调用方按 leaf 做文件/目录分流。
 */
async function locate(path: string): Promise<TreeNode | null> {
  const mySeq = ++locateSeq;
  try {
    const canonical = normalizeProjectPath(path);
    if (!canonical) return null;
    // 过滤会把不匹配节点 display:none 隐藏，定位前先清空（空串不触发 watch 也无需）
    filterKw.value = '';
    const segments = canonical.split('/');
    if (!segments.length) return null;
    // 根层节点要等 /tree 根请求回来（有界；过期定位提前结束）
    if (!(await waitForNode(segments[0], () => mySeq !== locateSeq))) return null;
    if (mySeq !== locateSeq) return null;
    // 逐级展开目标之前的所有父目录（前缀累积；未加载的等展开回调，已加载的直接展开）
    for (let i = 1; i < segments.length; i++) {
      const prefix = segments.slice(0, i).join('/');
      const node = treeRef.value?.getNode(prefix);
      if (!node) return null;
      if (!node.loaded) {
        await waitForExpand(node);
        if (mySeq !== locateSeq) return null;
      } else if (!node.expanded) {
        node.expand();
      }
    }
    if (mySeq !== locateSeq) return null;
    const target = treeRef.value?.getNode(canonical);
    if (!target) return null;
    // 目标本身是目录时也展开（Task 3 按 leaf 分流到目录视图）
    if (!target.data.leaf && !target.expanded) {
      if (!target.loaded) {
        await waitForExpand(target);
        if (mySeq !== locateSeq) return null;
      } else {
        target.expand();
      }
    }
    if (mySeq !== locateSeq) return null;
    treeRef.value?.setCurrentKey(canonical);
    // 懒加载 Node 实例没有 $el：等本轮 DOM 更新后按 data-key（= node-key 路径）找行
    await nextTick();
    if (mySeq !== locateSeq) return null;
    const rootEl = treeRef.value?.$el;
    if (!rootEl) return target.data;
    // 行还没挂上（展开动画/重渲染未完成）时再等一小段（有界），仍找不到就按「未渲染」处理
    const rendered = await waitForRowRendered(rootEl, canonical);
    if (mySeq !== locateSeq) return null;
    if (!rendered) return target.data;
    // 等展开动画结束、树层高度稳定后再滚：动画期间容器可滚动高度还没长出来，
    // 此时滚会被钳到 0（深层文件行停在容器外，见 fix(web) 文件树定位等树层展开稳定后再滚动）
    const scrollEl = rootEl.closest<HTMLElement>('.tree-scroll');
    if (scrollEl) await waitForTreeSettled(rootEl, scrollEl, canonical);
    if (mySeq !== locateSeq) return null;
    // 动画期间 Vue 可能重挂行节点，滚动前再取一次当前行
    const rowEl = findRow(rootEl, canonical);
    if (rowEl) scrollRowIntoView(rowEl, scrollEl);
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
