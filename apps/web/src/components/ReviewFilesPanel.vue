<template>
  <div class="rfp">
    <el-skeleton v-if="listState === 'loading'" :rows="3" animated />
    <el-alert v-else-if="listState === 'error'" type="error" :closable="false" show-icon :title="listError">
      <el-button size="small" @click="loadFiles">重试</el-button>
    </el-alert>
    <el-alert v-else-if="listState === 'empty'" type="info" :closable="false" show-icon title="该修订没有变更文件记录" />
    <template v-else>
      <!-- GitHub commit 页同款统计条：文件数 + 全量 ±N（按全量清单算，不随过滤变） -->
      <div class="rfp-head">
        <span class="sum">{{ summary.count }} 个文件变更</span>
        <span class="add">+{{ summary.additions }}</span>
        <span class="del">-{{ summary.deletions }}</span>
        <el-input v-model="filterQuery" size="small" clearable placeholder="按路径过滤（子串）" class="rfp-filter" />
      </div>

      <div class="rfp-body">
        <div class="rfp-list">
          <!-- GitHub 提交页 File tree 同款：目录行可展开/收起（▸/▾），文件行只显示文件名
               （title 悬停看全路径）、带 +N/−N 与徽标。树逻辑全部来自 view-model 纯函数
               （buildFileTree/flattenFileTree），这里只做缩进与点击接线；2059 文件不引虚拟滚动。 -->
          <div v-for="row in treeRows" :key="`${row.kind}:${row.path}`" class="rfp-row"
            :class="{ active: row.kind === 'file' && selected?.path === row.path }"
            :style="{ paddingLeft: 8 + row.depth * 14 + 'px' }" :title="row.path" @click="onRowClick(row)">
            <template v-if="row.kind === 'dir'">
              <span class="twist">{{ row.expanded ? '▾' : '▸' }}</span>
              <span class="dirname">{{ row.name }}/</span>
            </template>
            <template v-else>
              <span class="twist"></span>
              <b class="base">{{ row.name }}</b>
              <template v-if="row.file.stored">
                <span class="add">+{{ row.file.additions }}</span>
                <span class="del">-{{ row.file.deletions }}</span>
              </template>
              <span v-for="b in fileRowBadges(row.file)" :key="b" class="badge">{{ b }}</span>
              <!-- 浏览页是工作副本**现状**，不是评审版本——title 里必须说清，避免被当成 diff 的另一形态 -->
              <router-link class="browse" :to="browseUrl(row.file.path)"
                :title="`浏览页查看 ${row.path}（工作副本现状，非评审版本）`" @click.stop>↗</router-link>
            </template>
          </div>
          <div v-if="filtered.length === 0" class="rfp-none">没有匹配「{{ filterQuery.trim() }}」的文件</div>
        </div>

        <div class="rfp-main">
          <div v-if="state === 'idle'" class="rfp-none">点击左侧文件查看差异（左右分栏，双侧行号）</div>
          <el-skeleton v-else-if="state === 'loading'" :rows="8" animated />
          <el-alert v-else-if="state === 'error'" type="error" :closable="false" show-icon :title="error" />
          <el-alert v-else-if="state === 'noContent'" type="info" :closable="false" show-icon
            :title="noContentReason(selected, file)" />
          <template v-else-if="file">
            <!-- 落库截断（256KB 上限丢尾部 hunk）与 DiffViewer 自己的 2000 行显示截断是两回事，分开提示 -->
            <el-alert v-if="file.isTruncated" type="warning" :closable="false" show-icon
              title="该文件差异超过单文件上限，尾部未存储；+N/-N 计数为全量" style="margin-bottom: 6px" />
            <DiffViewer :files="[file]" />
          </template>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  fetchReviewFileDiff, fetchReviewFiles,
  type ReviewFileDiffDto, type ReviewFileItem, type ReviewFilesView,
} from '../api';
import DiffViewer from './DiffViewer.vue';
import { buildBrowseUrl } from '../utils/linkify';
import {
  buildFileTree, collectDirPaths, fileDiffErrorText, fileDiffState, fileRowBadges, filesSummary,
  filterFiles, flattenFileTree, noContentReason, type FileTreeRow,
} from '../views/review-view-model';

const props = defineProps<{ reviewId: number }>();

/** 已加载的单文件 diff（键 = 项目相对 path，与接口寻址同键）：停留期内切回不重拉 */
const cache = new Map<string, ReviewFileDiffDto>();

const view = ref<ReviewFilesView | null>(null);
const listLoading = ref(true);
const listError = ref('');
const filterQuery = ref('');
/** 展开的目录集合（键 = 目录完整路径，与树的节点寻址同键）。Vue3 的 ref 对 Set 深响应，add/delete 直接触发更新 */
const expandedDirs = ref(new Set<string>());
const selected = ref<ReviewFileItem | null>(null);
const loading = ref(false);
const error = ref('');
const file = ref<ReviewFileDiffDto | null>(null);

const files = computed(() => view.value?.files ?? []);
const filtered = computed(() => filterFiles(files.value, filterQuery.value));
const summary = computed(() => filesSummary(files.value));
/** 先过滤后建树（GitHub 稀疏树）：命中文件的祖先目录自动出现，无命中文件的目录整棵不出现 */
const treeNodes = computed(() => buildFileTree(filtered.value));
/**
 * 生效的展开集合：过滤态**强制全展开**——命中文件的祖先必须可见，否则过滤结果会「藏」在
 * 收起的目录里（GitHub 过滤时同款行为）；非过滤态用用户手动的展开/收起状态。
 */
const visibleDirs = computed(() => {
  if (filterQuery.value.trim()) return new Set(collectDirPaths(treeNodes.value));
  return expandedDirs.value;
});
/** 树 → 一维可见行（目录行 + 文件行带 depth），模板一个 v-for 渲染，收起的子树不出行 */
const treeRows = computed(() => flattenFileTree(treeNodes.value, visibleDirs.value));
const listState = computed<'loading' | 'error' | 'empty' | 'ready'>(() => {
  if (listLoading.value) return 'loading';
  if (listError.value) return 'error';
  return files.value.length > 0 ? 'ready' : 'empty';
});
const state = computed(() =>
  fileDiffState({ selected: selected.value, loading: loading.value, error: error.value, file: file.value }));

onMounted(loadFiles);

/** 清单自取（列表 = review_files ∪ commits.changed_files 的并集，api 侧已归一）。失败可重试。 */
async function loadFiles(): Promise<void> {
  listLoading.value = true;
  listError.value = '';
  try {
    view.value = await fetchReviewFiles(props.reviewId);
    // 默认全展开（与旧平铺清单等价，2059 文件已验证可渲染；收起反而更少 DOM）。
    // 重试/重载后清单可能变了，展开集合跟着清单重建。
    expandedDirs.value = new Set(collectDirPaths(buildFileTree(view.value.files)));
  } catch {
    listError.value = '变更文件清单加载失败';
  } finally {
    listLoading.value = false;
  }
}

/**
 * 点击一个文件：列表已知无内容的（stored=false 必然 404；isBinary/skipped 的 hunks 就是空）
 * 不发请求；其余按需取单文件 diff（列表接口不回 hunks，2059 文件的评审不能在清单页拖全量）。
 * 竞态守卫：慢请求回来时用户已切到别的文件 ⇒ 丢弃，一切以 selected.path 为准。
 */
async function open(f: ReviewFileItem): Promise<void> {
  selected.value = f;
  error.value = '';
  loading.value = false;
  file.value = cache.get(f.path) ?? null;
  if (!f.stored || f.isBinary || f.skipped) return;
  if (file.value) return;
  loading.value = true;
  try {
    const d = await fetchReviewFileDiff(props.reviewId, f.path);
    cache.set(f.path, d);
    if (selected.value?.path === f.path) file.value = d;
  } catch (e) {
    if (selected.value?.path === f.path) {
      error.value = fileDiffErrorText((e as { response?: { status?: number } }).response?.status);
    }
  } finally {
    if (selected.value?.path === f.path) loading.value = false;
  }
}

/** 展开态切换（目录行专用）：只在展开集合里加/删该目录路径，不触碰选中态 */
function toggleDir(path: string): void {
  if (expandedDirs.value.has(path)) expandedDirs.value.delete(path);
  else expandedDirs.value.add(path);
}

/** 行点击分发：目录行只切换展开/收起（不进 diff），文件行才走 open 按需取单文件 diff */
function onRowClick(row: FileTreeRow): void {
  if (row.kind === 'dir') toggleDir(row.path);
  else void open(row.file);
}

/** 浏览页链接（工作副本现状）：slugs 来自 files 接口响应，前端不另行推导 */
function browseUrl(path: string): string {
  return buildBrowseUrl({ productSlug: view.value?.productSlug ?? '', projectSlug: view.value?.projectSlug ?? '', path });
}
</script>

<style scoped>
.rfp-head { display: flex; align-items: center; gap: 10px; padding: 4px 0 8px; }
.sum { color: #57606a; font-size: 13px; }
.add { color: #1a7f37; font-size: 12px; }
.del { color: #cf222e; font-size: 12px; }
.rfp-filter { width: 240px; margin-left: auto; }
.rfp-body { display: flex; flex-direction: column; gap: 10px; }
.rfp-list { border: 1px solid #eee; border-radius: 4px; max-height: 40vh; overflow-y: auto; }
.rfp-row { display: flex; align-items: center; gap: 6px; padding: 3px 10px; cursor: pointer;
  font-size: 12px; font-family: Menlo, Consolas, monospace; border-bottom: 1px solid #f2f3f5; }
.rfp-row:last-child { border-bottom: none; }
.rfp-row:hover { background: #f7f8fa; }
.rfp-row.active { background: #eaf3ff; }
.twist { width: 13px; flex-shrink: 0; color: #6e7781; } /* 目录行的 ▸/▾；文件行空占位对齐 */
.dirname { color: #57606a; white-space: nowrap; }
.base { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.badge { color: #9a6700; background: #fff8c5; border-radius: 8px; padding: 0 6px; font-size: 11px; flex-shrink: 0; }
.browse { color: #0969da; text-decoration: none; flex-shrink: 0; }
.rfp-main { flex: 1; min-width: 0; }
.rfp-none { color: #aaa; font-size: 12px; padding: 10px; }
/* 宽屏左右分栏（列表固定 320px、diff 占满余宽）；窄屏上下堆叠、列表 40vh 内滚动 */
@media (min-width: 1100px) {
  .rfp-body { flex-direction: row; align-items: flex-start; }
  .rfp-list { width: 320px; flex-shrink: 0; max-height: 70vh; }
}
</style>
