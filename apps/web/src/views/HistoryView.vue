<template>
  <div class="kb-page">
    <ProjectNotFound v-if="notFound" />
    <template v-else>
    <PageHeader title="提交历史">
      <template #actions>
        <template v-if="project">
          <el-tag>{{ project.productSlug }} / {{ project.slug }}</el-tag>
          <StatusBadge :status="project.status" />
          <!-- 单文件历史模式（从文件浏览页 History 按钮带 path 进来）：标签可清除 = 回全项目历史 -->
          <el-tag v-if="filePath" closable type="info" @close="clearFilePath">文件：{{ filePath }}</el-tag>
          <router-link v-if="project.id" :to="`/projects/${project.id}`" class="back">← 项目首页</router-link>
        </template>
      </template>
    </PageHeader>

    <el-alert v-if="data?.asOf" type="info" :closable="false" show-icon
      :title="`数据截止于 ${new Date(data.asOf).toLocaleString()}`" />
    <el-alert v-if="data?.syncing" type="warning" :closable="false" show-icon
      title="缓存滞后于 SVN HEAD，正在回源同步（每 5 秒自动刷新）…" class="alert-gap" />

    <div class="kb-filters">
      <el-input v-model="author" placeholder="作者" class="f-author" clearable @keyup.enter="reload" />
      <el-date-picker v-model="range" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始" end-placeholder="结束" />
      <el-input v-model="kw" placeholder="提交说明关键字" class="f-kw" clearable @keyup.enter="reload" />
      <el-button type="primary" @click="reload">查询</el-button>
      <span class="loc">对比：</span>
      <el-input-number v-model="cmpFrom" :min="1" controls-position="right" />
      <span class="loc">→</span>
      <el-input-number v-model="cmpTo" :min="1" controls-position="right" />
      <el-button @click="goCompare">对比</el-button>
    </div>

    <div class="kb-card">
      <el-table v-loading="loading" :data="data?.items ?? []">
        <el-table-column prop="revision" label="Revision" width="100" />
        <el-table-column prop="author" label="作者" width="160" />
        <el-table-column label="时间" width="180">
          <template #default="{ row }">{{ new Date(row.date).toLocaleString() }}</template>
        </el-table-column>
        <el-table-column prop="message" label="说明" show-overflow-tooltip />
        <el-table-column label="定制" width="150">
          <template #default="{ row }">
            <template v-if="row.customizations?.length">
              <!-- customization-ledger 扩展：该修订关联到的定制（可多个）；点按跳台账定位条目 -->
              <el-tag v-for="c in row.customizations" :key="c.id" size="small" class="cust-tag"
                :title="`${c.customId}｜${c.models.join('/')}｜${c.customDate}`"
                @click.stop="gotoCustomization(c.id)">{{ c.customId }}</el-tag>
            </template>
            <span v-else class="cust-none">—</span>
          </template>
        </el-table-column>
        <el-table-column prop="changedCount" label="改动文件数" width="110" />
        <el-table-column label="操作" width="180">
          <template #default="{ row }">
            <!-- 跳 diff 详情页（评审页同款：左文件树 + 右新旧对比）。单文件历史模式透传 path，
                 详情页返回时带回，过滤态不丢。 -->
            <el-button link type="primary" @click="goDiff(row.revision)">查看 diff</el-button>
            <!-- 「加入评审」只对**整工程**历史开放（用户口径：单文件历史不管评审）：
                 已加入 → 跳该评审；未加入 → 手动挂进评审任务列表（与自动评审同款流程，含 AI 初审）。 -->
            <template v-if="!filePath">
              <router-link v-if="row.reviewId" :to="`/reviews/${row.reviewId}`" class="review-link">查看评审</router-link>
              <el-button v-else link type="success" :loading="reviewingRev === row.revision"
                @click="joinReview(row.revision)">加入评审</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-pagination v-model:current-page="page" :page-size="pageSize" :total="data?.total ?? 0"
      layout="prev, pager, next, total" class="pager" @current-change="load" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter, type LocationQueryValueRaw } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api, requestCommitReview, type CommitsPage, type ProjectView } from '../api';
import PageHeader from '../components/PageHeader.vue';
import StatusBadge from '../components/StatusBadge.vue';
import ProjectNotFound from '../components/ProjectNotFound.vue';

const route = useRoute();
const router = useRouter();
const productSlug = computed(() => String(route.params.productSlug));
const projectSlug = computed(() => String(route.params.projectSlug));
const project = ref<ProjectView | null>(null);
/** 名单过滤后 find 不到（slug 对不上或不在名单）：渲染统一「项目不存在」空态，不渲染半空布局 */
const notFound = ref(false);
/** 单文件历史：?path=<项目相对路径>（文件浏览页 History 按钮带入；服务端按 changed_files 后缀反查） */
const filePath = computed(() => (typeof route.query.path === 'string' ? route.query.path : ''));

const author = ref('');
const range = ref<[string, string] | null>(null);
const kw = ref('');
const page = ref(1);
const pageSize = 50;
const data = ref<CommitsPage | null>(null);
const loading = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

const cmpFrom = ref(1);
const cmpTo = ref(2);

/** 名单过滤后的 /projects 里 find 不到 → notFound 态（与服务端 404 同形口径） */
async function resolveProject(): Promise<void> {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug.value && p.slug === projectSlug.value) ?? null;
  notFound.value = project.value === null;
}

onMounted(async () => {
  await resolveProject();
  await load();
});

onBeforeUnmount(() => {
  stopPolling();
  reviewTimers.forEach(clearTimeout);
  reviewTimers = [];
});

watch(() => route.fullPath, async () => {
  await resolveProject();
  page.value = 1;
  await load();
});

function stopPolling(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

/** 点「定制」标签：跳台账页并 ?focus 定位该条目（customization-ledger 扩展） */
function gotoCustomization(id: number): void {
  if (!project.value) return;
  void router.push(`/projects/${project.value.id}/customizations?focus=${id}`);
}

async function load(): Promise<void> {
  if (!project.value) return;
  loading.value = true;
  try {
    const params: Record<string, unknown> = { page: page.value, pageSize };
    if (author.value) params.author = author.value;
    if (range.value) { params.from = range.value[0]; params.to = range.value[1]; }
    if (kw.value) params.q = kw.value;
    if (filePath.value) params.path = filePath.value;
    data.value = (await api.get<CommitsPage>(`/projects/${project.value.id}/commits`, { params })).data;
    stopPolling();
    if (data.value.syncing) timer = setInterval(() => void load(), 5000);   // syncing 轮询（design doc 第 5 节）
  } finally {
    loading.value = false;
  }
}

function reload(): void {
  page.value = 1;
  void load();
}

/** 去掉 ?path 回全项目历史（watch route.fullPath 会自动重拉） */
function clearFilePath(): void {
  void router.push({ path: `/history/${productSlug.value}/${projectSlug.value}`, query: {} });
}

/** diff 详情页地址：单文件历史模式透传 path（详情页返回时带回，过滤态不丢） */
function diffQuery(query: Record<string, LocationQueryValueRaw>): Record<string, LocationQueryValueRaw> {
  return filePath.value ? { ...query, path: filePath.value } : query;
}

function goDiff(rev: number): void {
  void router.push({ path: `/diff/${productSlug.value}/${projectSlug.value}`, query: diffQuery({ rev }) });
}

function goCompare(): void {
  if (cmpFrom.value >= cmpTo.value) return;
  void router.push({ path: `/diff/${productSlug.value}/${projectSlug.value}`, query: diffQuery({ from: cmpFrom.value, to: cmpTo.value }) });
}

/** 正在提交「加入评审」的 revision（行内按钮 loading 态） */
const reviewingRev = ref<number | null>(null);
/** 202 之后的自动刷新计时器（评审由 worker 异步创建，列表重查会带回新 reviewId） */
let reviewTimers: ReturnType<typeof setTimeout>[] = [];

/**
 * 「加入评审」：api 投 manual 批次给 worker 的 commit-review 队列，走与自动评审完全
 * 同款的流程（路由指派 → 建评审 → 变更文件落库 → 超时提醒 → AI 初审）。
 * 三态：已存在（200）→ 提示并标记该行；已提交（202）→ 提示 + 延迟两轮自动刷新等 reviewId；
 * 失败（404 = 该修订尚未同步等）→ 报后端原因。
 */
async function joinReview(rev: number): Promise<void> {
  if (!project.value) return;
  reviewingRev.value = rev;
  try {
    const r = await requestCommitReview(project.value.id, rev);
    if (r.reviewId) {
      ElMessage.success(`r${rev} 已在评审任务列表中（评审 #${r.reviewId}）`);
      markReviewed(rev, r.reviewId);
    } else if (r.queued) {
      ElMessage.success(r.reason || `r${rev} 的评审任务已提交，正在创建…`);
      // worker 建评审通常几秒（含拉 diff 落库可能到几十秒），两轮延迟重查足够覆盖常规时延
      reviewTimers.forEach(clearTimeout);
      reviewTimers = [4_000, 12_000].map((ms) => setTimeout(() => void load(), ms));
    } else {
      ElMessage.warning(`r${rev} 的评审请求已受理`);
    }
  } catch (e) {
    const msg = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
    ElMessage.error(msg || `加入评审失败（r${rev}）`);
  } finally {
    reviewingRev.value = null;
  }
}

/** 行内直接标记已评审（避免为拿一个 id 整页重查；后续 load 自然会带回同值） */
function markReviewed(rev: number, reviewId: number): void {
  const row = data.value?.items.find((c) => c.revision === rev);
  if (row && row.reviewId === null) row.reviewId = reviewId;
}
</script>

<style scoped>
.alert-gap { margin-top: var(--kb-space-2); }   /* 原内联 margin-top:6px 迁移，就近取 8px 令牌 */
.f-author { width: 140px; }
.f-kw { width: 220px; }
.pager { margin-top: var(--kb-space-3); justify-content: flex-end; }   /* 原内联 margin-top:10px 迁移，就近取 12px 令牌；右对齐与 ReviewListView/NotificationsView 同款 */
.loc { color: var(--kb-text-tertiary); font-size: 12px; }
.back { color: var(--kb-link); text-decoration: none; font-size: 13px; }
.review-link { color: var(--kb-success-text); font-size: 12px; margin-left: 8px; }
.cust-tag { margin: 1px 4px 1px 0; cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.cust-none { color: var(--kb-text-tertiary); }
</style>
