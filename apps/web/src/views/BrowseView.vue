<template>
  <div class="kb-page">
    <ProjectNotFound v-if="notFound" />
    <template v-else>
    <PageHeader title="代码浏览">
      <template #actions>
        <template v-if="project">
          <el-tag>{{ project.productSlug }} / {{ project.slug }}</el-tag>
          <StatusBadge :status="project.status" />
          <StatusBadge :status="project.indexStatus" />
          <span class="loc">浏览的是工作副本现状（数据随最近一次同步）</span>
          <router-link :to="`/projects/${project.id}`" class="back">← 项目首页</router-link>
        </template>
      </template>
    </PageHeader>

    <div class="layout">
      <div class="tree-col kb-card">
        <!-- project 加载完成后才挂树（组件靠 projectId 拉数据，null 期不渲染） -->
        <ProjectFileTree
          v-if="project"
          ref="treeRef"
          :project-id="project.id"
          :product-slug="productSlug()"
          :project-slug="projectSlug()"
        />
      </div>
      <div class="pane kb-card">
        <el-alert v-if="fileErr" :title="fileErr" type="warning" show-icon :closable="false" />
        <template v-else-if="html">
          <div class="file-head">
            <b>{{ routePath() }}</b>
            <span class="loc" v-if="fileMeta">{{ fileMeta.size }} 字节 · {{ fileMeta.lineCount }} 行</span>
            <span class="spacer"></span>
            <!-- GitHub blob 页右上角同款：看这个文件的提交历史（带 path 过滤去历史页） -->
            <el-button size="small" @click="goHistory">History</el-button>
          </div>
          <!-- eslint-disable-next-line vue/no-v-html：内容来自 Shiki 高亮器（对源码转义），非用户 HTML -->
          <div class="code" ref="codeEl" v-html="html"></div>
        </template>
        <el-empty v-else description="左侧选择文件" />
      </div>
    </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type FileResp, type ProjectView } from '../api';
import { getHighlighter, langOf } from '../shiki';
import PageHeader from '../components/PageHeader.vue';
import ProjectFileTree from '../components/ProjectFileTree.vue';
import type { TreeNode } from '../components/ProjectFileTree.vue';
import ProjectNotFound from '../components/ProjectNotFound.vue';
import StatusBadge from '../components/StatusBadge.vue';

const route = useRoute();
const router = useRouter();
const project = ref<ProjectView | null>(null);
/** 文件树组件实例（只取 defineExpose 的 locate；结构化类型比 InstanceType 更稳） */
const treeRef = ref<{ locate(path: string): Promise<TreeNode | null> } | null>(null);
/** 名单过滤后 find 不到（slug 对不上或不在名单）：渲染统一「项目不存在」空态，不渲染半空布局 */
const notFound = ref(false);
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
  notFound.value = project.value === null;
  await openFromRoute();
});

watch(() => route.fullPath, () => void openFromRoute());

/** 打开路由所指文件并滚动到 #L 行 */
async function openFromRoute(): Promise<void> {
  const p = routePath();
  if (!project.value || !p) { html.value = ''; return; }
  // 懒加载树刚挂载时根层还没回来：等一帧再定位（locate 内部另有有限重试，失败不抛）
  await nextTick();
  await treeRef.value?.locate(p);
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

/** el-tree 懒加载已抽到 ProjectFileTree 组件（项目详情页共用），本页只管右侧文件展示 */

/** 当前文件的提交历史：去历史页并带 path 过滤（后端按 changed_files 后缀反查） */
function goHistory(): void {
  void router.push({ path: `/history/${productSlug()}/${projectSlug()}`, query: { path: routePath() } });
}
</script>

<style scoped>
.loc { color: var(--kb-text-tertiary); font-size: 12px; }
.spacer { flex: 1; }
.back { color: var(--kb-link); text-decoration: none; font-size: 13px; }
.layout { display: flex; gap: 16px; align-items: flex-start; }
.tree-col { width: 320px; flex: none; }
/* 文件内容限高内滚：几千行的大文件不限高会把整页撑到视口好几倍。70vh 与 diff 面板
   （DiffViewer）同口径；#L 锚点滚动（scrollToHashLine）在容器内照常工作。 */
.pane { flex: 1; min-width: 0; max-height: 70vh; overflow-y: auto; }
.file-head { display: flex; gap: 12px; align-items: baseline; padding: 6px 0; position: sticky; top: 0;
  background: var(--kb-bg-card); z-index: 1; }
.code :deep(pre) { margin: 0; padding: 8px 0; overflow-x: auto; background: var(--kb-bg-card); border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); }
.code :deep(.line) { display: inline-block; width: 100%; padding-left: 56px; position: relative; min-height: 1.4em; }
.code :deep(.line::before) { content: attr(data-line); position: absolute; left: 0; width: 48px; text-align: right; color: var(--kb-text-tertiary); font-size: 12px; user-select: none; }
.code :deep(.line-hl) { background: var(--kb-hl-bg); }
</style>
