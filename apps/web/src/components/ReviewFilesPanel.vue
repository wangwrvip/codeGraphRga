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
               （buildFileTree/flattenFileTree），这里只做缩进与点击接线。 -->
          <!-- 分批渲染：评审 8 有 1714 行挤在一个目录下，一次全挂会把主线程冻结秒级——
               v-for 只吃 visibleRows（配额内），其余由宏任务逐批放行（见 renderQuota）。 -->
          <!-- 文件树缩进：随深度动态计算的布局值，无令牌可表达，允许的内联豁免 -->
          <div v-for="row in visibleRows" :key="`${row.kind}:${row.path}`" class="rfp-row"
            :class="{ active: row.kind === 'file' && selected?.path === row.path }"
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
              <template v-if="row.file.stored">
                <span class="add">+{{ row.file.additions }}</span>
                <span class="del">-{{ row.file.deletions }}</span>
              </template>
              <span v-for="b in fileRowBadges(row.file)" :key="b" class="badge">{{ b }}</span>
              <!-- 浏览页是工作副本**现状**，不是评审版本——title 里必须说清，避免被当成 diff 的另一形态。
                   链接用普通 <a> 而不是 router-link：两千行清单里逐行一个组件实例，展开/收起
                   批量挂载/销毁是大目录卡顿的主因之一；<a> + router.push 行为等价。 -->
              <a v-if="!readonly" class="browse" :href="browseUrl(row.file.path)"
                :title="`浏览页查看 ${row.path}（工作副本现状，非评审版本）`"
                @click.stop.prevent="goBrowse(row.file.path)">↗</a>
            </template>
          </div>
          <div v-if="visibleRows.length < treeRows.length" class="rfp-more">正在展开剩余 {{ treeRows.length - visibleRows.length }} 行…</div>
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
              title="该文件差异超过单文件上限，尾部未存储；+N/-N 计数为全量" class="truncated-alert" />
            <DiffViewer :files="[file]" :commentable="commentable" :submit-comment="submitComment"
              :comments="comments" :my-id="myId" :review-status="reviewStatus"
              :update-comment="updateComment" :remove-comment="removeComment" :adopt-comment="adoptComment"
              :known-ai-bodies="knownAiBodies"
              :focus="focus" @locate-missed="emit('locateMissed', $event)" />
          </template>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch, watchEffect } from 'vue';
import { useRouter } from 'vue-router';
import {
  fetchReviewFileDiff, fetchReviewFiles,
  type ReviewComment, type ReviewFileDiffDto, type ReviewFileItem, type ReviewFilesView,
} from '../api';
import DiffViewer from './DiffViewer.vue';
import TreeIcon from './TreeIcon.vue';
import { buildBrowseUrl } from '../utils/linkify';
import { hasVisibleNewLine } from '../utils/diff-rows';
import {
  buildFileTree, collectDirPaths, fileDiffErrorText, fileDiffState, fileRowBadges, filesSummary,
  filterFiles, flattenFileTree, noContentReason, type FileTreeRow,
} from '../views/review-view-model';

const props = defineProps<{
  reviewId: number;
  /** 评审页开启行级「＋」；历史/浏览场景不传即保持只读 */
  commentable?: boolean;
  /** 行级评论提交（由详情页提供，失败返回 false 以保留编辑器内容） */
  submitComment?: (target: { path: string; line: number; body: string }) => Promise<boolean>;
  /** 评论定位目标；nonce 变化即重新定位。未传时面板行为不变 */
  focus?: { path: string; line: number; nonce: number } | null;
  /** diff 行内展示的评论（详情页已按 AI 过滤/忽略状态筛好）；不传时行为不变 */
  comments?: ReviewComment[];
  myId?: number | null;
  reviewStatus?: string;
  /** 行内编辑 / 删除回调；返回是否成功（失败时行内编辑框保留内容） */
  updateComment?: (id: number, body: string) => Promise<boolean>;
  removeComment?: (c: ReviewComment) => Promise<boolean>;
  /** 采纳行内 AI 意见的回调（由详情页提供，与 AI 意见区共用 adoptAi） */
  adoptComment?: (c: ReviewComment, body: string) => Promise<boolean>;
  /** 当前评审的全部 AI 原文（用于解析旧格式采纳评论的 AI 引用与采纳评论边界） */
  knownAiBodies?: string[];
  /** 分享只读模式（review-share-token）：隐藏「↗ 浏览源码」等站内跳转；行内评论由 commentable 另行关闭 */
  readonly?: boolean;
}>();

const emit = defineEmits<{
  located: [{ path: string; line: number }];
  locateMissed: [string];
}>();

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

const router = useRouter();

/**
 * 分批渲染配额：行集变化时只先挂前 INITIAL 行，剩余的由宏任务每次追加 CHUNK 行
 * （watchEffect 的 setTimeout 泵）。实测依据：评审 8 有 1714 行挤在 nvram_redis/redis-src
 * 一个目录下，jsdom 里一次全挂要 ~1.3-1.9s（Chrome 再叠布局/绘制更长），主线程整段冻结；
 * 分批后每个宏任务只做一小段 patch，展开大目录表现为「渐进补齐」而不是整页卡死。
 * 清单小于 INITIAL 行时（绝大多数评审）行为与一次性渲染完全一致。
 */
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
/** v-for 实际吃的行集：配额内的前缀（key 稳定，追加只 patch 新行） */
const visibleRows = computed(() => treeRows.value.slice(0, renderQuota.value));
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

/**
 * 评论定位（review-detail-locate-comment）：先预检文件与目标行是否可定位，
 * 全部通过才切换选中文件并通知详情页滚到顶部；任何一步失败都只提示、不改变当前视图（D1）。
 */
let locateToken = 0;

async function locate(focus: { path: string; line: number }): Promise<void> {
  const token = ++locateToken;
  const target = files.value.find((f) => f.path === focus.path);
  if (!target) {
    if (listLoading.value) return;              // 清单未加载完：等 files watcher 再试
    if (listError.value) emit('locateMissed', listError.value);
    else emit('locateMissed', `变更文件清单中找不到该文件：${focus.path}`);
    return;
  }
  if (!target.stored || target.isBinary || target.skipped) {
    emit('locateMissed', noContentReason(target, null));
    return;
  }
  let d: ReviewFileDiffDto | null =
    cache.get(target.path) ?? (selected.value?.path === target.path ? file.value : null);
  if (!d) {
    try {
      d = await fetchReviewFileDiff(props.reviewId, target.path);
      cache.set(target.path, d);
    } catch (e) {
      emit('locateMissed', fileDiffErrorText((e as { response?: { status?: number } }).response?.status));
      return;
    }
  }
  if (token !== locateToken) return;            // 连续点击时只保留最后一次
  if (!hasVisibleNewLine(d, focus.line)) {
    emit('locateMissed', '该行不在当前差异中（可能被截断或未存储）');
    return;
  }
  selected.value = target;
  error.value = '';
  loading.value = false;
  file.value = d;
  emit('located', { path: focus.path, line: focus.line });
}

watch([() => props.focus, files], ([focus]) => {
  if (!focus) return;
  void locate(focus);
});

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

/** 浏览页跳转（站内 SPA 导航）：与 router-link 等价，但不在两千行里逐行实例化组件 */
function goBrowse(path: string): void {
  void router.push(browseUrl(path));
}

/** 浏览页链接（工作副本现状）：slugs 来自 files 接口响应，前端不另行推导 */
function browseUrl(path: string): string {
  return buildBrowseUrl({ productSlug: view.value?.productSlug ?? '', projectSlug: view.value?.projectSlug ?? '', path });
}
</script>

<style scoped>
.rfp-head { display: flex; align-items: center; gap: 10px; padding: 4px 0 8px; }
.sum { color: var(--kb-text-secondary); font-size: 13px; }
.add { color: var(--kb-success-text); font-size: 12px; }
.del { color: var(--kb-danger-text); font-size: 12px; }
.rfp-filter { width: 240px; margin-left: auto; }
.rfp-body { display: flex; flex-direction: column; gap: 10px; }
.rfp-list { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); max-height: 40vh; overflow-y: auto; }
.rfp-row { display: flex; align-items: center; gap: 6px; padding: 3px 10px; cursor: pointer;
  font-size: 12px; font-family: Menlo, Consolas, monospace; border-bottom: 1px solid var(--kb-border);
  /* 视口外的行让浏览器跳过布局/绘制（不支持时自动降级为普通渲染），配额分批只管挂载成本 */
  content-visibility: auto; contain-intrinsic-size: auto 24px; }
.rfp-row:last-child { border-bottom: none; }
.rfp-row:hover { background: var(--kb-bg-subtle); }
.rfp-row.active { background: var(--kb-primary-light-9); }
.twist { width: 13px; flex-shrink: 0; color: var(--kb-text-secondary); } /* 目录行的 ▸/▾；文件行空占位对齐 */
.dirname { color: var(--kb-text-secondary); white-space: nowrap; }
.base { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.badge { color: var(--kb-hl-text); background: var(--kb-hl-bg); border-radius: var(--kb-radius-md); padding: 0 6px; font-size: 11px; flex-shrink: 0; }
.browse { color: var(--kb-link); text-decoration: none; flex-shrink: 0; }
.rfp-main { flex: 1; min-width: 0; }
.rfp-none { color: var(--kb-text-tertiary); font-size: 12px; padding: 10px; }
.rfp-more { color: var(--kb-text-tertiary); font-size: 12px; padding: 6px 10px; border-top: 1px solid var(--kb-border); }
.truncated-alert { margin-bottom: var(--kb-space-2); }   /* 原内联 margin-bottom:6px 迁移，就近取 8px 令牌 */
/* 宽屏左右分栏（列表固定 320px、diff 占满余宽）；窄屏上下堆叠、列表 40vh 内滚动 */
@media (min-width: 1100px) {
  .rfp-body { flex-direction: row; align-items: flex-start; }
  .rfp-list { width: 320px; flex-shrink: 0; max-height: 80vh; }
}
</style>
