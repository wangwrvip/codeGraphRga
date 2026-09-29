<template>
  <div class="cdv kb-page">
    <ProjectNotFound v-if="notFound" />
    <template v-else>
    <PageHeader :title="title">
      <template #actions>
        <router-link :to="historyUrl" class="back">← 提交历史</router-link>
        <el-tag v-if="filePath" type="info">文件：{{ filePath }}</el-tag>
        <el-tag v-if="project">{{ project.productSlug }} / {{ project.slug }}</el-tag>
        <StatusBadge v-if="project" :status="project.status" />
      </template>
    </PageHeader>

    <!-- 取数阶段：排队（202 轮询中）/ 加载 / 失败三态，与文件树就绪态互斥 -->
    <el-alert v-if="err" type="error" :title="err" :closable="false" show-icon>
      <el-button size="small" @click="reload">重试</el-button>
    </el-alert>
    <el-alert v-else-if="pulling" type="info" :title="pulling" :closable="false" show-icon />
    <el-skeleton v-else-if="loading" :rows="6" animated />
    <template v-else-if="files.length > 0">
      <!-- GitHub commit 页同款统计条：文件数 + 全量 ±N（按全量清单算，不随过滤变） -->
      <div class="cdv-head kb-card">
        <span class="sum">{{ summary.count }} 个文件变更</span>
        <span class="add">+{{ summary.additions }}</span>
        <span class="del">-{{ summary.deletions }}</span>
        <el-input v-model="filterQuery" size="small" clearable placeholder="按路径过滤（子串）" class="cdv-filter" />
      </div>

      <div class="cdv-body">
        <div class="cdv-list kb-card">
          <!-- 树结构/分批渲染与评审面板（ReviewFilesPanel）同一套：目录行展开/收起（▸/▾），
               文件行显示文件名（title 悬停看全路径）+ +N/−N。行点击是纯内存查找（diff 已整段
               在手），没有评审面板那种按文件寻址的二级请求。 -->
          <!-- 文件树缩进：随深度动态计算的布局值，无令牌可表达，允许的内联豁免 -->
          <div v-for="row in visibleRows" :key="`${row.kind}:${row.path}`" class="cdv-row"
            :class="{ active: row.kind === 'file' && selectedPath === row.path }"
            :style="{ paddingLeft: 8 + row.depth * 14 + 'px' }" :title="row.path" @click="onRowClick(row)">
            <template v-if="row.kind === 'dir'">
              <span class="twist">{{ row.expanded ? '▾' : '▸' }}</span>
              <TreeIcon kind="dir" />
              <span class="dirname">{{ row.name }}/</span>
            </template>
            <template v-else>
              <span class="twist"></span>
              <TreeIcon kind="file" />
              <b class="base">{{ row.name }}</b>
              <span class="add">+{{ row.file.additions }}</span>
              <span class="del">-{{ row.file.deletions }}</span>
              <a class="browse" :href="browseUrl(row.file.path)"
                :title="`浏览页查看 ${row.path}（工作副本现状，非该修订版本）`"
                @click.stop.prevent="goBrowse(row.file.path)">↗</a>
            </template>
          </div>
          <div v-if="visibleRows.length < treeRows.length" class="cdv-more">正在展开剩余 {{ treeRows.length - visibleRows.length }} 行…</div>
          <div v-if="filtered.length === 0" class="cdv-none">没有匹配「{{ filterQuery.trim() }}」的文件</div>
        </div>

        <div class="cdv-main">
          <div v-if="!selectedFile" class="cdv-none">点击左侧文件查看差异（左右分栏，双侧行号）</div>
          <!-- DiffViewer 与评审/浏览页同一组件：2000 行显示截断、行折叠都是它自带的行为 -->
          <DiffViewer v-else :files="[selectedFile]" />
        </div>
      </div>
    </template>
    <el-alert v-else type="info" :closable="false" show-icon
      :title="filePath ? '该文件在此修订没有文本差异（可能是纯属性变更）' : '该区间没有文件差异'" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type DiffFileDto, type ProjectView } from '../api';
import DiffViewer from '../components/DiffViewer.vue';
import PageHeader from '../components/PageHeader.vue';
import ProjectNotFound from '../components/ProjectNotFound.vue';
import StatusBadge from '../components/StatusBadge.vue';
import TreeIcon from '../components/TreeIcon.vue';
import { buildBrowseUrl } from '../utils/linkify';
import {
  buildFileTree, collectDirPaths, diffFilesToItems, filterFiles, filesSummary, flattenFileTree, type FileTreeRow,
} from './review-view-model';

const route = useRoute();
const router = useRouter();
const productSlug = computed(() => String(route.params.productSlug));
const projectSlug = computed(() => String(route.params.projectSlug));
const project = ref<ProjectView | null>(null);
/** 名单过滤后 find 不到（slug 对不上或不在名单）：渲染统一「项目不存在」空态，不渲染半空布局 */
const notFound = ref(false);

/** 单修订：?rev=N（与 r{N-1} 比）；区间：?from=A&to=B。两者都缺 = 参数不完整 */
const rev = computed(() => numQuery('rev'));
const from = computed(() => numQuery('from'));
const to = computed(() => numQuery('to'));
const isRange = computed(() => rev.value === null && from.value !== null && to.value !== null);

/** 单文件模式：?path=<项目相对路径>（单文件历史的「查看 diff」带入）。双职责：
 *  ① 请求参数——api 端按它过滤，只回该文件的差异（落库/入队仍是整修订）；
 *  ② 返回历史页时带回，单文件过滤态不丢。 */
const filePath = computed(() => (typeof route.query.path === 'string' ? route.query.path : ''));

const historyUrl = computed(() => ({
  path: `/history/${productSlug.value}/${projectSlug.value}`,
  query: filePath.value ? { path: filePath.value } : {},
}));

const title = computed(() =>
  isRange.value ? `r${from.value} → r${to.value} 的变更对比` : rev.value !== null ? `r${rev.value} 的变更（与 r${rev.value - 1} 对比）` : '版本差异');

const files = ref<DiffFileDto[]>([]);
const loading = ref(false);
const err = ref('');
/** 202 排队中的提示文案（diff 由 worker 异步代拉落库，本页轮询到落库完成） */
const pulling = ref('');

/** 202 轮询参数：2s × 45 次 ≈ 90s 上限（大 diff 如 r4161 要几十秒），超时提示重点重试 */
const PULL_INTERVAL_MS = 2000;
const PULL_MAX_ATTEMPTS = 45;
/** 竞态守卫：query 变化重载或组件卸载都会递增它，在飞/排队的响应回来时对不上号即丢弃 */
let loadSeq = 0;

const filterQuery = ref('');
/** 展开的目录集合（键 = 目录完整路径）。Vue3 的 ref 对 Set 深响应，add/delete 直接触发更新 */
const expandedDirs = ref(new Set<string>());
const selectedPath = ref('');

const items = computed(() => diffFilesToItems(files.value));
const filtered = computed(() => filterFiles(items.value, filterQuery.value));
const summary = computed(() => filesSummary(items.value));
/** 先过滤后建树（GitHub 稀疏树）；过滤态强制全展开，否则命中会「藏」在收起的目录里 */
const treeNodes = computed(() => buildFileTree(filtered.value));
const visibleDirs = computed(() => {
  if (filterQuery.value.trim()) return new Set(collectDirPaths(treeNodes.value));
  return expandedDirs.value;
});
const treeRows = computed(() => flattenFileTree(treeNodes.value, visibleDirs.value));

/** 分批渲染配额（与 ReviewFilesPanel 同款）：大 diff（r4161=2059 文件）一次全挂会冻结主线程 */
const INITIAL_ROW_QUOTA = 200;
const ROW_CHUNK = 200;
const renderQuota = ref(INITIAL_ROW_QUOTA);
watch(treeRows, (rows) => { renderQuota.value = Math.min(INITIAL_ROW_QUOTA, rows.length); });
watchEffect((onCleanup) => {
  const total = treeRows.value.length;
  if (renderQuota.value >= total) return;
  const t = setTimeout(() => { renderQuota.value = Math.min(total, renderQuota.value + ROW_CHUNK); }, 0);
  onCleanup(() => clearTimeout(t));
});
const visibleRows = computed(() => treeRows.value.slice(0, renderQuota.value));

/** 选中文件：从原始 diff 数组按 path 取（带 hunks；清单行只是树渲染的元数据投影） */
const selectedFile = computed(() => files.value.find((f) => f.path === selectedPath.value) ?? null);

onMounted(async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug.value && p.slug === projectSlug.value) ?? null;
  notFound.value = project.value === null;
  await start();
});

onBeforeUnmount(() => { loadSeq++; });

/** query 变化（换 rev / 换区间）重新取数；loadSeq 让在飞的旧响应作废 */
watch(() => route.fullPath, () => { void start(); });

function numQuery(key: string): number | null {
  const v = route.query[key];
  const n = typeof v === 'string' ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function reload(): void { void start(); }

async function start(): Promise<void> {
  if (!project.value) return;
  if (rev.value === null && !isRange.value) { err.value = '参数不完整：需要 ?rev=N 或 ?from=A&to=B'; return; }
  const seq = ++loadSeq;
  files.value = [];
  selectedPath.value = '';
  filterQuery.value = '';
  err.value = '';
  pulling.value = '';
  loading.value = true;
  await fetchDiff(seq, 0);
}

/**
 * 取数：api 容器 svn 不可达，diff 由宿主 worker 拉取落库——首次请求通常回 202 {queued:true}
 * （已入队），这里轮询同一端点到落库完成为止；竞态守卫：seq 对不上（已重载/已卸载）即丢弃。
 */
async function fetchDiff(seq: number, attempt: number): Promise<void> {
  /** 单文件模式的 path 只过滤响应（api 端落库/入队仍整修订），与轮询三态语义无关 */
  const params = filePath.value ? { path: filePath.value } : {};
  try {
    const r = isRange.value
      ? await api.get<DiffFileDto[] | { queued: true; reason: string }>(
        `/projects/${project.value!.id}/compare`, { params: { from: from.value, to: to.value, ...params } })
      : await api.get<DiffFileDto[] | { queued: true; reason: string }>(
        `/projects/${project.value!.id}/commits/${rev.value}/diff`, { params });
    if (seq !== loadSeq) return;
    if (Array.isArray(r.data)) {
      files.value = r.data;
      expandedDirs.value = new Set(collectDirPaths(buildFileTree(diffFilesToItems(r.data))));
      pulling.value = '';
    } else {
      if (attempt >= PULL_MAX_ATTEMPTS) {
        pulling.value = '';
        err.value = 'diff 拉取超时（SVN 服务器响应太慢），可稍后再点重试';
        return;
      }
      pulling.value = r.data.reason || '正在从 SVN 拉取 diff…';
      setTimeout(() => { if (seq === loadSeq) void fetchDiff(seq, attempt + 1); }, PULL_INTERVAL_MS);
    }
  } catch (e) {
    if (seq !== loadSeq) return;
    pulling.value = '';
    err.value = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason ?? 'diff 加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

/** 行点击分发：目录行切换展开/收起，文件行按路径选中（内存查找，无网络请求） */
function onRowClick(row: FileTreeRow): void {
  if (row.kind === 'dir') {
    if (expandedDirs.value.has(row.path)) expandedDirs.value.delete(row.path);
    else expandedDirs.value.add(row.path);
  } else {
    selectedPath.value = row.path;
  }
}

/** 浏览页跳转（站内 SPA 导航；链接是工作副本现状，非该修订版本） */
function goBrowse(path: string): void {
  void router.push(browseUrl(path));
}

function browseUrl(path: string): string {
  return buildBrowseUrl({ productSlug: productSlug.value, projectSlug: projectSlug.value, path });
}
</script>

<style scoped>
.back { color: var(--kb-link); text-decoration: none; font-size: 13px; }
.cdv-head { display: flex; align-items: center; gap: 10px; }   /* 内边距由 kb-card 供给（原 padding: 4px 0 8px 随卡片化移除） */
.sum { color: var(--kb-text-secondary); font-size: 13px; }
.add { color: var(--kb-success-text); font-size: 12px; }
.del { color: var(--kb-danger-text); font-size: 12px; }
.cdv-filter { width: 240px; margin-left: auto; }
.cdv-body { display: flex; flex-direction: column; gap: 10px; margin-top: var(--kb-space-3); }
.cdv-list { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); max-height: 40vh; overflow-y: auto; }
.cdv-row { display: flex; align-items: center; gap: 6px; padding: 3px 10px; cursor: pointer;
  font-size: 12px; font-family: Menlo, Consolas, monospace; border-bottom: 1px solid var(--kb-border);
  /* 视口外的行让浏览器跳过布局/绘制（不支持时自动降级为普通渲染），配额分批只管挂载成本 */
  content-visibility: auto; contain-intrinsic-size: auto 24px; }
.cdv-row:last-child { border-bottom: none; }
.cdv-row:hover { background: var(--kb-bg-subtle); }
.cdv-row.active { background: var(--kb-primary-light-9); }
.twist { width: 13px; flex-shrink: 0; color: var(--kb-text-secondary); }
.dirname { color: var(--kb-text-secondary); white-space: nowrap; }
.base { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.browse { color: var(--kb-link); text-decoration: none; flex-shrink: 0; }
.cdv-main { flex: 1; min-width: 0; }
.cdv-none { color: var(--kb-text-tertiary); font-size: 12px; padding: 10px; }
.cdv-more { color: var(--kb-text-tertiary); font-size: 12px; padding: 6px 10px; border-top: 1px solid var(--kb-border); }
/* 宽屏左右分栏（列表固定 320px、diff 占满余宽）；窄屏上下堆叠、列表 40vh 内滚动 */
@media (min-width: 1100px) {
  .cdv-body { flex-direction: row; align-items: flex-start; }
  .cdv-list { width: 320px; flex-shrink: 0; max-height: 70vh; }
}
</style>
