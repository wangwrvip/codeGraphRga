<template>
  <div>
    <div class="head">
      <h2 style="margin: 0">代码浏览</h2>
      <template v-if="project">
        <el-tag>{{ project.productSlug }} / {{ project.slug }}</el-tag>
        <StatusBadge :status="project.status" />
        <StatusBadge :status="project.indexStatus" />
        <span class="loc">浏览的是工作副本现状（数据随最近一次同步）</span>
      </template>
    </div>

    <div class="layout">
      <div class="tree-col">
        <el-input v-model="filterKw" size="small" placeholder="过滤已加载节点" clearable style="margin-bottom: 6px" />
        <el-tree
          ref="treeRef"
          class="tree"
          lazy
          :load="loadNode"
          :props="{ label: 'name', isLeaf: 'leaf' }"
          node-key="path"
          :filter-node-method="filterNode"
          @node-click="onNodeClick"
        />
      </div>
      <div class="pane">
        <el-alert v-if="fileErr" :title="fileErr" type="warning" show-icon :closable="false" />
        <template v-else-if="html">
          <div class="file-head">
            <b>{{ routePath }}</b>
            <span class="loc" v-if="fileMeta">{{ fileMeta.size }} 字节 · {{ fileMeta.lineCount }} 行</span>
          </div>
          <!-- eslint-disable-next-line vue/no-v-html：内容来自 Shiki 高亮器（对源码转义），非用户 HTML -->
          <div class="code" ref="codeEl" v-html="html"></div>
        </template>
        <el-empty v-else description="左侧选择文件" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type FileResp, type ProjectView, type TreeResp } from '../api';
import { getHighlighter, langOf } from '../shiki';
import StatusBadge from '../components/StatusBadge.vue';

interface TreeNode { name: string; path: string; leaf: boolean; size?: number }

const route = useRoute();
const router = useRouter();
const project = ref<ProjectView | null>(null);
const treeRef = ref<{ filter: (kw: string) => void } | null>(null);
const filterKw = ref('');
const codeEl = ref<HTMLElement>();
const html = ref('');
const fileErr = ref('');
const fileMeta = ref<FileResp | null>(null);

const productSlug = () => String(route.params.productSlug);
const projectSlug = () => String(route.params.projectSlug);
const routePath = () => (typeof route.params.path === 'string' ? route.params.path : '');

onMounted(async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug() && p.slug === projectSlug()) ?? null;
  await openFromRoute();
});

watch(() => route.fullPath, () => void openFromRoute());

/** 目录树关键字过滤（delta spec：支持折叠/过滤）——只作用于已加载节点 */
watch(filterKw, (kw) => treeRef.value?.filter(kw));

function filterNode(kw: string, data: TreeNode): boolean {
  if (!kw) return true;
  return data.name.toLowerCase().includes(kw.toLowerCase());
}

/** 打开路由所指文件并滚动到 #L 行 */
async function openFromRoute(): Promise<void> {
  const p = routePath();
  if (!project.value || !p) { html.value = ''; return; }
  await loadFile(p);
}

async function loadFile(path: string): Promise<void> {
  fileErr.value = '';
  fileMeta.value = null;
  try {
    const r = await api.get<FileResp>(`/projects/${project.value!.id}/file`, { params: { path } });
    fileMeta.value = r.data;
    const highlighter = await getHighlighter();
    html.value = highlighter.codeToHtml(r.data.content, { lang: langOf(path), theme: 'github-light' });
    await nextTick();
    markLines();
    scrollToHashLine();
  } catch (e) {
    html.value = '';
    const status = (e as { response?: { status?: number } }).response?.status;
    const reason = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason;
    const size = (e as { response?: { data?: { size?: number } } }).response?.data?.size;
    fileErr.value = reason
      ? `${reason}${size ? `（${size} 字节）` : ''}`
      : status === 403 ? '路径越界'
      : status === 404 ? '文件不存在'
      : '文件加载失败';
  }
}

/** shiki 每行输出 .line span——补 data-line 供 CSS 行号与锚点滚动 */
function markLines(): void {
  codeEl.value?.querySelectorAll('.line').forEach((el, i) => {
    (el as HTMLElement).dataset.line = String(i + 1);
  });
}

function scrollToHashLine(): void {
  const m = /^#L(\d+)$/.exec(route.hash);
  if (!m) return;
  const line = codeEl.value?.querySelector(`[data-line="${m[1]}"]`) as HTMLElement | null;
  if (line) {
    line.scrollIntoView({ block: 'center' });
    line.classList.add('line-hl');
  }
}

/** el-tree 懒加载：level 0 = 根层；目录在前由后端保证 */
async function loadNode(node: { level: number; data?: TreeNode }, resolve: (children: TreeNode[]) => void): Promise<void> {
  if (!project.value) { resolve([]); return; }
  const parent = node.level === 0 ? '' : node.data!.path;
  const r = await api.get<TreeResp>(`/projects/${project.value.id}/tree`, { params: { path: parent } });
  resolve([
    ...r.data.dirs.map((d): TreeNode => ({ name: d, path: parent ? `${parent}/${d}` : d, leaf: false })),
    ...r.data.files.map((f): TreeNode => ({ name: f.name, path: parent ? `${parent}/${f.name}` : f.name, leaf: true, size: f.size })),
  ]);
}

function onNodeClick(data: TreeNode): void {
  if (data.leaf) void router.push({ path: `/browse/${productSlug()}/${projectSlug()}/${data.path}` });
}
</script>

<style scoped>
.head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; }
.loc { color: #888; font-size: 12px; }
.layout { display: flex; gap: 16px; align-items: flex-start; }
.tree-col { width: 320px; flex: none; }
.pane { flex: 1; min-width: 0; }
.file-head { display: flex; gap: 12px; align-items: baseline; padding: 6px 0; }
.code :deep(pre) { margin: 0; padding: 8px 0; overflow-x: auto; background: #fff; border: 1px solid #eee; border-radius: 4px; }
.code :deep(.line) { display: inline-block; width: 100%; padding-left: 56px; position: relative; min-height: 1.4em; }
.code :deep(.line::before) { content: attr(data-line); position: absolute; left: 0; width: 48px; text-align: right; color: #aaa; font-size: 12px; user-select: none; }
.code :deep(.line-hl) { background: #fff8c5; }
</style>
