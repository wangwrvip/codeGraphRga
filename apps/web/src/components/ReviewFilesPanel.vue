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
          <!-- 裸 div 行（2059 文件不引虚拟滚动，实测卡顿再二段渲染）。目录段灰、文件名粗（GitHub 风）。 -->
          <div v-for="f in filtered" :key="f.path" class="rfp-row" :class="{ active: selected?.path === f.path }"
            :title="f.path" @click="open(f)">
            <span class="dir">{{ splitFilePath(f.path).dir }}</span><b class="base">{{ splitFilePath(f.path).base }}</b>
            <template v-if="f.stored">
              <span class="add">+{{ f.additions }}</span>
              <span class="del">-{{ f.deletions }}</span>
            </template>
            <span v-for="b in fileRowBadges(f)" :key="b" class="badge">{{ b }}</span>
            <!-- 浏览页是工作副本**现状**，不是评审版本——title 里必须说清，避免被当成 diff 的另一形态 -->
            <router-link class="browse" :to="browseUrl(f.path)"
              :title="`浏览页查看 ${f.path}（工作副本现状，非评审版本）`" @click.stop>↗</router-link>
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
  fileDiffErrorText, fileDiffState, fileRowBadges, filesSummary, filterFiles, noContentReason, splitFilePath,
} from '../views/review-view-model';

const props = defineProps<{ reviewId: number }>();

/** 已加载的单文件 diff（键 = 项目相对 path，与接口寻址同键）：停留期内切回不重拉 */
const cache = new Map<string, ReviewFileDiffDto>();

const view = ref<ReviewFilesView | null>(null);
const listLoading = ref(true);
const listError = ref('');
const filterQuery = ref('');
const selected = ref<ReviewFileItem | null>(null);
const loading = ref(false);
const error = ref('');
const file = ref<ReviewFileDiffDto | null>(null);

const files = computed(() => view.value?.files ?? []);
const filtered = computed(() => filterFiles(files.value, filterQuery.value));
const summary = computed(() => filesSummary(files.value));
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
.dir { color: #6e7781; white-space: nowrap; }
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
