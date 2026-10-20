<template>
  <div class="pft">
    <el-input v-model="filterKw" size="small" placeholder="过滤已加载节点" clearable class="filter" />
    <!-- 懒加载树（fgv100 有 1.5 万文件，必须按目录逐层拉 /tree，不能一次全量）；
         目录行 el-tree 自带展开/收起，文件行点击由父路由接管（onNodeClick push /browse）。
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
import { ref, watch } from 'vue';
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

interface TreeNode { name: string; path: string; leaf: boolean; size?: number }

const router = useRouter();
const treeRef = ref<{ filter: (kw: string) => void } | null>(null);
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

/** 文件行点击 → /browse/<product>/<project>/<path>（目录行 el-tree 自行展开，不进这里的事件语义） */
function onNodeClick(data: TreeNode): void {
  if (data.leaf) void router.push({ path: `/browse/${props.productSlug}/${props.projectSlug}/${data.path}` });
}
</script>

<style scoped>
.pft { min-width: 0; }
.filter { margin-bottom: var(--kb-space-1); }
/* 树自身限高内滚（与 .pane / DiffViewer 同口径 70vh）：目录展开只滚这一层，页面高度不随树增长 */
.tree-scroll { max-height: 70vh; overflow-y: auto; }
.node-label { display: inline-flex; align-items: center; gap: 6px; }
</style>
