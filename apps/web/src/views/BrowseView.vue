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
        <!-- 文件头在滚动容器之外：内容只在自己的滚动区里移动，不会被头遮住 -->
        <div v-if="showHead" class="file-head">
          <span class="crumbs">
            <!-- 首段是项目名（GitHub blob 页仓库名同款）：点击离开浏览页，进入项目详情 -->
            <router-link v-if="project" :to="projectUrl" class="crumb">{{ project.slug }}</router-link>
            <template v-for="(s, i) in pathSegments" :key="s.path">
              <span class="crumb-sep">/</span>
              <a v-if="!s.last" class="crumb" @click="gotoDir(s.path)">{{ s.name }}</a>
              <!-- 末段是当前文件/目录：只让左侧树定位，不改变路由 -->
              <b v-else class="crumb-current" @click="treeRef?.locate(s.path)">{{ s.name }}</b>
            </template>
          </span>
          <span class="loc" v-if="kind === 'file' && fileMeta">{{ fileMeta.size }} 字节 · {{ fileMeta.lineCount }} 行</span>
          <span class="loc" v-else-if="kind === 'dir' && !dirLoading && !dirErr">{{ dirEntries.length }} 项</span>
          <span class="spacer"></span>
          <!-- GitHub blob 页右上角同款：看这个文件的提交历史（带 path 过滤去历史页）；目录没有历史入口 -->
          <el-button v-if="kind === 'file'" size="small" @click="goHistory">History</el-button>
        </div>
        <div class="pane-body">
          <el-alert v-if="fileErr" :title="fileErr" type="warning" show-icon :closable="false" />
          <!-- 有 path 但内容未就绪：先给骨架屏，不显示「左侧选择文件」（文案在语义上是撒谎） -->
          <el-skeleton v-else-if="loading" :rows="6" animated />
          <template v-else-if="kind !== 'none'">
            <!-- 文件：Shiki 高亮后的整文件 -->
            <!-- eslint-disable-next-line vue/no-v-html：内容来自 Shiki 高亮器（对源码转义），非用户 HTML -->
            <div v-if="kind === 'file'" class="code" ref="codeEl" v-html="html"></div>
            <!-- 目录：一层子项（目录在前、文件带大小），点击继续下钻或打开文件 -->
            <template v-else>
              <el-alert v-if="dirErr" :title="dirErr" type="warning" show-icon :closable="false" />
              <el-skeleton v-else-if="dirLoading" :rows="4" animated />
              <el-empty v-else-if="!dirEntries.length" description="目录为空" />
              <ul v-else class="dir-list">
                <li v-for="e in dirEntries" :key="e.path" class="dir-row" @click="openEntry(e)">
                  <TreeIcon :kind="e.leaf ? 'file' : 'dir'" />
                  <span class="dir-name">{{ e.name }}</span>
                  <span class="loc" v-if="e.size !== undefined">{{ e.size }} 字节</span>
                </li>
              </ul>
            </template>
          </template>
          <el-empty v-else description="左侧选择文件" />
        </div>
      </div>
    </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type FileResp, type ProjectView, type TreeResp } from '../api';
import { getHighlighter, langOf } from '../shiki';
import PageHeader from '../components/PageHeader.vue';
import ProjectFileTree from '../components/ProjectFileTree.vue';
import { normalizeProjectPath } from '../components/ProjectFileTree.vue';
import type { TreeNode } from '../components/ProjectFileTree.vue';
import ProjectNotFound from '../components/ProjectNotFound.vue';
import StatusBadge from '../components/StatusBadge.vue';
import TreeIcon from '../components/TreeIcon.vue';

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
/** 右侧内容形态：none=未选择、file=文件、dir=目录列表 */
const kind = ref<'none' | 'file' | 'dir'>('none');
/** 路由已指向某路径但内容还没就绪（定位/取数期间）：右侧用骨架屏占位，不显示空态 */
const loading = ref(false);
const dirEntries = ref<TreeNode[]>([]);
const dirLoading = ref(false);
const dirErr = ref('');
/** 异步加载序号：路由快速切换时丢弃过期响应（与 CommitDiffView 同款竞态守卫）；只在 openFromRoute 递增 */
let loadSeq = 0;

const productSlug = () => String(route.params.productSlug);
const projectSlug = () => String(route.params.projectSlug);
/** 当前路由的项目相对路径（规范形：去首尾斜杠、丢弃空段；与树 key / 目录条目同坐标系） */
const routePath = () =>
  normalizeProjectPath(typeof route.params.path === 'string' ? route.params.path : '');

/** 文件头面包屑分段：每段带累计前缀；根级文件只有一段（last 恒真，不产生空目录链接） */
const pathSegments = computed(() => {
  const parts = routePath().split('/').filter(Boolean);
  return parts.map((name, i) => ({
    name,
    path: parts.slice(0, i + 1).join('/'),
    last: i === parts.length - 1,
  }));
});

/** 文件头只在有内容可展示时出现：错误/骨架/空态没有路径语义，避免「空白头 + 提示」双层结构 */
const showHead = computed(() => !fileErr.value && !loading.value && kind.value !== 'none');

/** 项目详情页地址：文件头首段（项目名）的跳转目标；project 为 null 时整页已是 ProjectNotFound */
const projectUrl = computed(() => (project.value ? `/projects/${project.value.id}` : ''));

/** 清空右侧展示状态：切路由时先归零，避免上一文件的残留内容闪现在新路径下（不动 loadSeq） */
function resetAll(): void {
  html.value = '';
  fileMeta.value = null;
  fileErr.value = '';
  dirEntries.value = [];
  dirErr.value = '';
  kind.value = 'none';
  dirLoading.value = false;
  loading.value = false;
}

onMounted(async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug() && p.slug === projectSlug()) ?? null;
  notFound.value = project.value === null;
  await openFromRoute();
});

watch(() => route.fullPath, () => void openFromRoute());

/**
 * 打开路由所指文件/目录：先让左侧树定位（返回节点供分流），再决定右侧形态。
 * 空 path 保持「左侧选择文件」空态且不发任何请求；有 path 时先置 loading，
 * 内容就绪前右侧显示骨架屏（不是空态）。
 */
async function openFromRoute(): Promise<void> {
  const p = routePath();
  const seq = ++loadSeq;
  resetAll();
  if (!project.value || !p) return;
  loading.value = true;
  try {
    // 懒加载树刚挂载时根层还没回来：等一帧再定位（locate 内部另有有界重试，失败不抛）
    await nextTick();
    const node = await treeRef.value?.locate(p);
    if (seq !== loadSeq) return;
    if (node && !node.leaf) {
      const r = await loadDir(p, seq);
      // 显式目录也 404：目录已不存在，按目录加载失败展示（「文件不存在」只属于文件探测兜底）
      if (r === 'notfound' && seq === loadSeq) dirErr.value = '目录加载失败';
      return;
    }
    if (node && node.leaf) { await loadFile(p); return; }
    // 树里没有该路径（例如文件刚被删/树请求失败）：先按文件探测，仅 404 才当目录兜底；
    // 403/413/网络等错误必须留在错误态，不能把「读不到」误展示成空目录
    const r = await loadFile(p);
    if (seq !== loadSeq) return;
    if (r !== 'missing') return;
    const dir = await loadDir(p, seq);
    // /file 与 /tree 都 404：真实原因是文件不存在（loadDir 入口清掉了探测文案，这里还原）
    if (dir === 'notfound' && seq === loadSeq) {
      kind.value = 'none';
      fileErr.value = '文件不存在';
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

/**
 * 打开文件（三态返回）：仅 404 回 'missing'（可能是目录，由调用方决定是否兜底），
 * 403/413/415/网络等一律 'error'——不能把所有异常都当成目录信号。过期请求返回
 * 'error' 且不覆盖新状态（调用方另有 seq 检查，不会触发目录兜底）。
 */
async function loadFile(path: string): Promise<'ok' | 'missing' | 'error'> {
  const seq = loadSeq;
  fileErr.value = '';
  fileMeta.value = null;
  try {
    const r = await api.get<FileResp>(`/projects/${project.value!.id}/file`, { params: { path } });
    if (seq !== loadSeq) return 'error';
    const highlighter = await getHighlighter();
    if (seq !== loadSeq) return 'error';
    const code = highlighter.codeToHtml(r.data.content, { lang: langOf(path), theme: 'github-light' });
    if (seq !== loadSeq) return 'error';
    fileMeta.value = r.data;
    html.value = code;
    // 先撤 loading 再切 file：否则骨架屏优先于 .code 渲染，markLines 会在 codeEl 为空时白跑
    loading.value = false;
    kind.value = 'file';
    await nextTick();
    markLines();
    scrollToHashLine();
    return 'ok';
  } catch (e) {
    if (seq !== loadSeq) return 'error';
    html.value = '';
    kind.value = 'none';
    const status = (e as { response?: { status?: number } }).response?.status;
    const reason = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason;
    const size = (e as { response?: { data?: { size?: number } } }).response?.data?.size;
    if (status === 404) {
      fileErr.value = reason
        ? `${reason}${size ? `（${size} 字节）` : ''}`
        : '文件不存在';
      return 'missing';
    }
    // 403（路径越界）/413（文件过大）/415（二进制）/网络等一律 error，绝不落目录视图
    fileErr.value = reason
      ? `${reason}${size ? `（${size} 字节）` : ''}`
      : status === 403 ? '路径越界'
      : '文件加载失败';
    return 'error';
  }
}

/**
 * 打开目录：只拉一层子项（/tree?path=，目录在前、文件带 size），绝不用目录路径去探 /file。
 * seq 来自 openFromRoute；过期响应（含 finally 的 loading 复位）一律丢弃。
 * 返回三态：404 回 'notfound' 由调用方按语境出文案（文件探测兜底 vs 显式目录）；
 * 其它错误已写 dirErr，回 'error'。
 */
async function loadDir(path: string, seq: number): Promise<'ok' | 'notfound' | 'error'> {
  kind.value = 'dir';
  dirLoading.value = true;
  // 目录分支自带 dirLoading 骨架屏，关掉文件分支的 loading 占位
  loading.value = false;
  dirErr.value = '';
  // 清掉文件探测（node 为 null 时的兜底）留下的「文件不存在」，让骨架屏在请求期间可见
  fileErr.value = '';
  try {
    const r = await api.get<TreeResp>(`/projects/${project.value!.id}/tree`, { params: { path } });
    if (seq !== loadSeq) return 'error';
    // 规范化拼路径：path 已无首尾斜杠，条目路径不会出现 //
    dirEntries.value = [
      ...r.data.dirs.map((d): TreeNode => ({ name: d, path: normalizeProjectPath(`${path}/${d}`), leaf: false })),
      ...r.data.files.map((f): TreeNode => ({ name: f.name, path: normalizeProjectPath(`${path}/${f.name}`), leaf: true, size: f.size })),
    ];
    return 'ok';
  } catch (e) {
    if (seq !== loadSeq) return 'error';
    dirEntries.value = [];
    const status = (e as { response?: { status?: number } }).response?.status;
    if (status === 404) return 'notfound';
    dirErr.value = '目录加载失败';
    return 'error';
  } finally {
    if (seq === loadSeq) dirLoading.value = false;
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

/** 目录条目点击：目录进入下一级目录视图、文件进入文件视图（分流统一由 openFromRoute 负责） */
function openEntry(e: TreeNode): void {
  void router.push({ path: `/browse/${productSlug()}/${projectSlug()}/${e.path}` });
}

/** 面包屑目录前缀跳转：只换路由前缀，右侧按文件/目录分流仍由 openFromRoute 负责 */
function gotoDir(prefix: string): void {
  void router.push({ path: `/browse/${productSlug()}/${projectSlug()}/${prefix}` });
}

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
/* 文件内容限高内滚：几千行的大文件不限高会把整页撑到视口好几倍。80vh 与 diff 面板
   （DiffViewer）同口径。卡片本身不滚动：纵向 flex 让 file-head 固定在顶部，
   滚动只发生在 .pane-body —— 裁剪线贴着文件头下沿，内容不可能钻到头底下被盖住。
   #L 锚点滚动（scrollToHashLine）会自动落在最近的滚动祖先 .pane-body 内。 */
.pane { flex: 1; min-width: 0; max-height: 80vh; display: flex; flex-direction: column; overflow: hidden; }
/* 文件头在正常流里且不被压缩；下边框就是滚动区的裁剪边界 */
.file-head { display: flex; gap: 12px; align-items: baseline; padding: 6px 0; flex: none;
  border-bottom: 1px solid var(--kb-border); }
/* 唯一滚动层：min-height: 0 是 flex 子项能收缩的前提，否则内容会撑高容器、overflow 失效 */
.pane-body { flex: 1; min-height: 0; overflow-y: auto; }
/* 路径面包屑：非末段是目录链接（点击跳前缀目录），末段是当前文件/目录（点击只定位左侧树） */
.crumbs { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; min-width: 0; }
.crumb { color: var(--kb-link); text-decoration: none; cursor: pointer; }
.crumb:hover { text-decoration: underline; }
.crumb-sep { color: var(--kb-text-tertiary); }
.crumb-current { cursor: pointer; }
.code :deep(pre) { margin: 0; padding: 8px 0; overflow-x: auto; background: var(--kb-bg-card); border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); }
.code :deep(.line) { display: inline-block; width: 100%; padding-left: 56px; position: relative; min-height: 1.4em; }
.code :deep(.line::before) { content: attr(data-line); position: absolute; left: 0; width: 48px; text-align: right; color: var(--kb-text-tertiary); font-size: 12px; user-select: none; }
.code :deep(.line-hl) { background: var(--kb-hl-bg); }
.dir-list { list-style: none; margin: 0; padding: 0; }
.dir-row { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: var(--kb-radius-sm);
  cursor: pointer; font-size: 14px; }
.dir-row:hover { background: var(--kb-bg-subtle); }
.dir-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
