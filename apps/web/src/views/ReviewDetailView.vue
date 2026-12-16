<template>
  <div class="kb-page">
    <PageHeader title="评审详情">
      <template #actions>
        <el-button v-if="!shareMode" link @click="goBack">← 返回</el-button>
        <template v-if="detail">
          <el-tag>{{ detail.review.revision }}</el-tag>
          <el-tag :type="STATUS_TAG[detail.review.status] ?? 'info'">{{ statusLabel(detail.review.status) }}</el-tag>
        </template>
        <el-tag v-if="shareMode" type="info">邮件链接只读</el-tag>
      </template>
    </PageHeader>

    <el-alert v-if="shareMode" type="info" :closable="false" show-icon class="share-banner"
      title="通过邮件链接查看，仅可浏览本条评审（不可评论、表决或转派）" />

    <!-- 评审进度（逐人表态一览）：行序 = 名单序（api 按用户 id 升序）；终态后本区只读，
         表态按钮随 vote.canVote=false 自然消失，不需要额外分支。 -->
    <div v-if="detail" class="kb-card">
      <el-descriptions :column="1" border size="small">
        <el-descriptions-item label="评审进度">{{ progress.approved }}/{{ progress.total }} 已通过</el-descriptions-item>
        <el-descriptions-item v-for="row in progress.rows" :key="row.userId" :label="row.username">
          <el-tag size="small" :type="row.verdict === 'approved' ? 'success' : row.verdict === 'rejected' ? 'danger' : 'info'">
            {{ row.verdict === 'approved' ? '已通过' : row.verdict === 'rejected' ? '已驳回' : '未表态' }}
          </el-tag>
        </el-descriptions-item>
      </el-descriptions>
    </div>

    <!-- 提交信息：只读库内 commits 缓存；缺行时显示「暂无提交信息」而不是整页报错 -->
    <div v-if="detail" class="kb-card gap">
      <div class="section-title">提交信息</div>
      <el-descriptions v-if="detail.commit" :column="1" border size="small">
        <el-descriptions-item label="修订号">r{{ detail.review.revision }}</el-descriptions-item>
        <el-descriptions-item label="作者">{{ detail.commit.author }}</el-descriptions-item>
        <el-descriptions-item label="提交时间">{{ commitTime }}</el-descriptions-item>
        <el-descriptions-item label="提交说明"><pre class="commit-msg">{{ detail.commit.message }}</pre></el-descriptions-item>
      </el-descriptions>
      <el-alert v-else type="info" :closable="false" show-icon title="暂无提交信息" />
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" :closable="false" show-icon />
    <el-alert v-if="opError" type="error" :title="opError" :closable="false" show-icon class="op-error" />
    <el-alert v-if="meError" type="warning" :title="meError" :closable="false" show-icon class="op-error">
      <el-button size="small" @click="loadMe">重试</el-button>
    </el-alert>

    <template v-if="detail">
      <!-- 变更文件 + 差异合并为一个面板（原始需求：文件可点击，点开后左右分栏显示新旧文件、带行号）。
           面板自取 /reviews/:id/files 与 /file-diff（读库为主，api 容器不必可达源库），
           清单/单文件的降级在面板内部各自呈现，与影响面互不遮蔽。 -->
      <div class="kb-card gap">
        <div class="section-title">变更文件</div>
        <ReviewFilesPanel :review-id="reviewId" :commentable="!shareMode" :readonly="shareMode"
          :submit-comment="submitLineComment"
          :comments="inlineComments" :my-id="myId" :review-status="detail.review.status"
          :update-comment="updateInlineComment" :remove-comment="removeComment" :adopt-comment="adoptAi"
          :known-ai-bodies="allAiBodies"
          :focus="locateTarget" @located="onLocated" @locate-missed="onLocateMissed" />
      </div>

      <!-- 影响面：**接口恒 200**（impact 为 null 即后端合成的「尚未计算」），是业务状态不是错误；
           网络/5xx 失败另有 impactError 错误态（不再被误显示为「尚未计算」） -->
      <div class="kb-card gap">
        <div class="section-title">影响面</div>
        <el-alert v-if="impactError" type="error" :closable="false" show-icon :title="impactError">
          <el-button size="small" @click="loadImpact">重试</el-button>
        </el-alert>
        <el-alert v-else-if="impactState === 'unavailable'" type="info" :closable="false" show-icon title="影响面尚未计算" />
        <el-skeleton v-else-if="impactState === 'loading'" :rows="3" animated />
        <ImpactPanel v-else :impact="impact" :readonly="shareMode" />
      </div>

      <!-- 行级评论锚点：点「在这一行写评论」打开输入框并带上 {path, line} -->
      <div class="kb-card gap">
        <div class="section-title">意见</div>
        <el-alert v-if="aiNotice" type="info" :closable="false" show-icon class="ai-batch-notice" :title="aiNotice" />
        <!-- OPT-05：已有旧 AI 意见但本轮状态是 pending/unavailable 时，状态提示不被旧意见掩盖 -->
        <el-alert v-if="aiStatusNotice" :type="aiStatusNotice.type" :closable="false" show-icon
          class="ai-batch-notice" :title="aiStatusNotice.title" />
        <!-- AI 引擎切换（admin）：「llm-rag / Claude 哪个评得准」的对比入口。重跑会**替换所选
             引擎**的旧意见、保留另一引擎的意见，两份结论在下方各自带引擎标签并列展示。 -->
        <div v-if="isAdmin" class="ai-bar">
          <span class="ai-bar-label">AI 初审引擎</span>
          <el-radio-group v-model="aiEngine" size="small" :disabled="aiRerunning">
            <el-radio-button value="llm-rag">llm-rag</el-radio-button>
            <el-radio-button value="claude-headless">Claude</el-radio-button>
          </el-radio-group>
          <el-button size="small" type="primary" :loading="aiRerunning" @click="rerunAi">重新初审</el-button>
          <span v-if="detail.review.aiEngine" class="loc">上次引擎：{{ detail.review.aiEngine }}</span>
        </div>
        <!-- OPT-09：评论加载失败不再静默显示成「还没有评审建议」 -->
        <el-alert v-if="commentsError" type="error" :closable="false" show-icon class="ai-batch-notice" :title="commentsError">
          <el-button size="small" @click="loadComments">重试</el-button>
        </el-alert>
        <ReviewCommentList :comments="comments" :files="detail.changedFiles" :ai-empty-text="aiEmptyText"
          :my-id="myId" :review-status="detail.review.status" :readonly="shareMode"
          :ai-filter="aiFilter" :ignored-ids="aiIgnored" :adopt-comment="adoptAi"
          @comment="submitAtTarget" @locate="locateComment"
          @ai-filter-change="onAiFilter" @ignore="ignoreAi"
          @update="updateComment" @remove="removeComment" />
      </div>

      <!-- 表态放在页面最底部：看完代码并在下方写完评审建议之后，提交动作就在手边。
           客户端显隐**只是体验**：服务端对每一笔评审独立判定「非指派 → 403 仅被指派评审人可操作」
           （admin 也不例外），前端隐藏按钮只是不给出一个必然失败的按钮，不作为鉴权依据。
           1.2 后流转词表只收 approved/rejected（无「开始」语义），表态即投票。
           「转派」（review-delegation）挂在同一分支：入口条件与表态**完全相同**（当前评审人 + 非终态 +
           未表态），复用 vote.canVote 即可，不另写一份判定；服务端对转派独立判定 404/409/403/400。 -->
      <div v-if="!shareMode" class="kb-card gap vote-bar">
        <template v-if="detail && vote.canVote">
          <el-button :loading="delegating" @click="openDelegate">转派</el-button>
          <el-button type="success" :loading="voting" @click="doVote('approved')">通过</el-button>
          <el-button type="danger" :loading="voting" @click="doVote('rejected')">驳回</el-button>
        </template>
        <span v-else-if="detail && !vote.canVote && vote.reason" class="loc">{{ vote.reason }}</span>
      </div>
    </template>

    <el-skeleton v-else-if="loading" :rows="6" animated />

    <!-- 转派选人：只列可访问该项目的用户（服务端已过滤停用/customizer/自己/当前名单），远程按用户名搜索 -->
    <el-dialog v-model="delegateOpen" title="转派评审" width="420px" append-to-body>
      <div class="loc delegate-hint">把这笔评审转派给可访问本项目的其他用户；转派后你不再是评审人（不能表决），但仍可查看。</div>
      <el-select v-model="delegatePick" filterable remote :remote-method="onSearchCandidates" :loading="candidateLoading"
        placeholder="搜索用户名" class="delegate-select">
        <el-option v-for="u in candidateOptions" :key="u.id" :label="u.username" :value="u.id" />
      </el-select>
      <el-alert v-if="candidateSearched && candidateOptions.length === 0 && !candidateLoading" type="info" :closable="false"
        show-icon class="op-error" title="没有可转派的用户（需可访问本项目且不在当前名单）" />
      <template #footer>
        <el-button @click="delegateOpen = false">取消</el-button>
        <el-button type="primary" :loading="delegating" :disabled="delegatePick === null" @click="doDelegate">确认转派</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useRoute, useRouter } from 'vue-router';
import {
  addReviewComment, api, delegateReview, deleteReviewComment, fetchCommitImpact, fetchDelegationCandidates, fetchReview,
  fetchReviewComments, rerunAiReview, transitionReview, updateReviewComment,
  type AiEngineName, type CommitImpact, type DelegationCandidate, type ReviewComment, type ReviewDetail,
} from '../api';
import ImpactPanel from '../components/ImpactPanel.vue';
import PageHeader from '../components/PageHeader.vue';
import ReviewCommentList from '../components/ReviewCommentList.vue';
import ReviewFilesPanel from '../components/ReviewFilesPanel.vue';
import { authState, ensureAuthState } from '../auth-state';
import { reviewShareToken } from '../share-token';
import {
  aiBatchNotice, canVoteReview, impactSectionState, statusLabel, verdictProgress,
  visibleAiComments, voteAvailability, type AiSeverityFilter,
} from './review-view-model';

const STATUS_TAG: Record<string, string> = { pending: 'warning', reviewing: '', approved: 'success', rejected: 'danger' };

const route = useRoute();
const router = useRouter();
const reviewId = Number(route.params.id);
/** 邮件分享只读模式（review-share-token）：有该评审 token 即成立；所有写操作/站内跳转隐藏 */
const shareMode = computed(() => reviewShareToken(reviewId) !== null);

/**
 * 返回「来的那一页」：正常从列表 push 进来，走 history.back（popstate）触发路由
 * scrollBehavior 的 savedPosition，把来源页还原到离开时的滚动位置（评审列表由
 * keep-alive 缓存，页码/过滤条件原样保留）。直接打开详情链接（新标签页，无站内
 * 历史，vue-router 写入的 history.state.back 为空）时兜底去评审列表。
 */
function goBack(): void {
  if (window.history.state?.back) router.back();
  else void router.push('/reviews');
}

const detail = ref<ReviewDetail | null>(null);
const comments = ref<ReviewComment[]>([]);
/** 影响面单独取：详情接口在「尚未计算」时给 null，而影响面接口会把 NULL 合成 unavailable + reason */
const impact = ref<CommitImpact | null>(null);
const impactLoading = ref(true);
const loading = ref(true);
const loadError = ref('');
const opError = ref('');
/** OPT-09：三类独立加载失败各自留错误态，不再静默退化成空态/未计算/非评审人 */
const commentsError = ref('');
const impactError = ref('');
const meError = ref('');
const myId = ref<number | null>(null);
/** 评论定位目标：path + 新增侧行号 + nonce（重复点同一锚点也要重新定位） */
const locateTarget = ref<{ path: string; line: number; nonce: number } | null>(null);
let locateNonce = 0;
/** AI 意见的等级过滤与忽略状态：AI 意见区与 diff 行内共用（review-detail-inline-comments） */
const aiFilter = ref<AiSeverityFilter>('all');
const aiIgnored = ref<Set<number>>(new Set());
/** diff 行内展示：全部人工评论 + 当前 AI 意见区可见的 AI 评论 */
const inlineComments = computed(() => {
  const visibleAi = new Set(
    visibleAiComments(comments.value, { filter: aiFilter.value, ignored: aiIgnored.value }).map((c) => c.id),
  );
  return comments.value.filter((c) => c.source === 'human' || visibleAi.has(c.id));
});
/** 全部 AI 原文：供行内采纳评论解析（包括被等级过滤/忽略隐藏的 AI 意见，保证旧格式能拆出 AI 引用） */
const allAiBodies = computed(() =>
  comments.value.filter((c) => c.source === 'ai').map((c) => c.body));

/** 我的表态：detail.verdicts 里 userId 是我的那行（api 只有已落票的行）；未表态/未登录为 null */
const myVerdict = computed(() => detail.value?.verdicts.find((v) => v.userId === myId.value)?.verdict ?? null);
const vote = computed(() => voteAvailability({
  status: detail.value?.review.status ?? '',
  isAssignee: canVoteReview(detail.value?.review.assigneeIds ?? [], myId.value),
  myVerdict: myVerdict.value,
}));
const progress = computed(() => verdictProgress({
  assigneeIds: detail.value?.review.assigneeIds ?? [],
  assignees: detail.value?.assignees ?? [],
  verdicts: detail.value?.verdicts ?? [],
}));
const voting = ref(false);
const impactState = computed(() => impactSectionState({ loading: impactLoading.value, impact: impact.value }));
/** AI 意见区为空时的说明：`ai_state` 本身就说明了「是没跑还是跑不出来」 */
const aiEmptyText = computed(() => {
  const s = detail.value?.review.aiState;
  if (s === 'pending') return 'AI 初审尚未开始';
  if (s === 'running') return 'AI 初审进行中';
  if (s === 'partial') return `AI 初审部分完成：${detail.value?.review.aiError ?? '有批次失败'}，成功批次意见见下方`;
  if (s === 'unavailable') return `AI 初审不可用：${detail.value?.review.aiError ?? '原因未知'}`;
  if (s === 'failed') return `AI 初审失败：${detail.value?.review.aiError ?? '原因未知'}`;
  return '暂无 AI 意见';
});

/** 分批评审提示条（ai_batch 非空才渲染；小提交与存量行不出现） */
const aiNotice = computed(() => aiBatchNotice(detail.value?.review.aiBatch ?? null));

/**
 * OPT-05：已有 AI 意见但本轮状态是 pending/unavailable/failed 时的显式提示。
 * 不改变「意见列表照常展示」的行为，只在列表上方提示这些意见可能来自更早一轮，
 * 避免旧意见把 unavailable/pending 状态完全掩盖（之前不可用文案只在零意见时显示）。
 */
const aiStatusNotice = computed<{ type: 'info' | 'warning'; title: string } | null>(() => {
  const r = detail.value?.review;
  if (!r || !comments.value.some((c) => c.source === 'ai')) return null;
  if (r.aiState === 'pending') {
    return { type: 'info', title: 'AI 初审进行中，完成后自动刷新；下方可能为更早一轮的意见' };
  }
  if (r.aiState === 'unavailable') {
    return { type: 'warning', title: `AI 初审不可用：${r.aiError ?? '原因未知'}（下方为更早一轮的意见）` };
  }
  if (r.aiState === 'failed') {
    return { type: 'warning', title: `AI 初审失败：${r.aiError ?? '原因未知'}（下方为更早一轮的意见）` };
  }
  return null;
});

/** OPT-04：AI 初审轮询（首次加载 pending 与手动重跑共用）：5s 一次、最多 60 次（5 分钟） */
const AI_POLL_INTERVAL_MS = 5_000;
const AI_POLL_MAX_ATTEMPTS = 60;

/** 提交时间按本地时区展示；没有提交信息时不渲染（详情区已有「暂无提交信息」空态） */
const commitTime = computed(() =>
  detail.value?.commit ? new Date(detail.value.commit.date).toLocaleString() : '');

onMounted(async () => {
  stripShareTokenQuery();
  // 影响面接口要读 detail 里的 projectId/revision：必须先等详情完成再发起。
  // 之前与 loadDetail 并行时，首次渲染/刷新时 detail 还是 null，loadImpact 会抛错并
  // 误显示「影响面加载失败」；点重试时详情已回来，所以出现「重试能显示、刷新又失败」。
  await loadDetail();
  await Promise.all([
    loadComments(),
    shareMode.value ? Promise.resolve() : loadImpact(),
    shareMode.value ? Promise.resolve() : loadMe(),
  ]);
  // OPT-04：首次打开时若 AI 初审还在排队/进行中，主动有界轮询，AI 完成后自动刷新
  if (detail.value?.review.aiState === 'pending') pollAi(AI_POLL_MAX_ATTEMPTS);
});

/** 地址栏 token 读取后移除（守卫已存入 sessionStorage），减少复制/日志暴露；刷新仍可用 */
function stripShareTokenQuery(): void {
  if (typeof route.query.token !== 'string') return;
  const query = { ...route.query };
  delete query.token;
  void router.replace({ path: route.path, query });
}

onUnmounted(() => {
  clearTimeout(aiPollTimer);
  if (candidateTimer) clearTimeout(candidateTimer);
});

// —— AI 引擎切换（admin）：换引擎重跑做准确度对比；分享只读模式下不出现 ——
const isAdmin = computed(() => !shareMode.value && authState.role === 'admin');
const aiEngine = ref<AiEngineName>('llm-rag');
const aiRerunning = ref(false);
let aiPollTimer: ReturnType<typeof setTimeout> | undefined;

/** 默认选中这笔评审上次用的引擎（null——从未跑过——保持 llm-rag） */
watch(() => detail.value?.review.aiEngine, (e) => {
  if (e === 'llm-rag' || e === 'claude-headless') aiEngine.value = e;
});

/**
 * 重新初审：服务端重置 ai_state 后入队（202）。此后轮询刷新——claude CLI 一次可能跑几十秒到
 * 两三分钟（含分批），统一用 `AI_POLL_INTERVAL_MS`/`AI_POLL_MAX_ATTEMPTS`（5s × 60 = 5 分钟）；
 * ai_state 离开 pending 即收手（判断是泛化的 !== 'pending'，done/partial/unavailable 等任何非
 * pending 值都停）。到点仍未出结果就停在「按钮可再点」状态，用户手动刷新也能看到。
 */
async function rerunAi(): Promise<void> {
  opError.value = '';
  try {
    await rerunAiReview(reviewId, aiEngine.value);
  } catch (e) {
    const status = (e as { response?: { status?: number } }).response?.status;
    opError.value = status === 403 ? '仅管理员可重新初审' : responseMessage(e, '重新初审提交失败');
    return;
  }
  ElMessage.success(`已提交（${aiEngine.value}），初审进行中，稍候自动刷新`);
  aiRerunning.value = true;
  pollAi(AI_POLL_MAX_ATTEMPTS);
}

function pollAi(attempts: number): void {
  clearTimeout(aiPollTimer);
  if (attempts <= 0) { aiRerunning.value = false; return; }
  aiPollTimer = setTimeout(async () => {
    await Promise.all([loadDetail(), loadComments()]);
    if (detail.value?.review.aiState !== 'pending') { aiRerunning.value = false; return; }
    pollAi(attempts - 1);
  }, AI_POLL_INTERVAL_MS);
}

async function loadDetail(): Promise<void> {
  loading.value = true;
  try {
    detail.value = await fetchReview(reviewId);
    // 分享模式不调 /projects/:id/commits/:rev/impact，直接用详情里的 impact；
    // null 仍是「尚未计算」业务状态（与登录首屏的口径一致）。
    if (shareMode.value) {
      impact.value = detail.value.impact ?? null;
      impactLoading.value = false;
    }
  } catch {
    loadError.value = shareMode.value ? '链接无效或已失效' : '评审详情加载失败';
  } finally {
    loading.value = false;
  }
}

async function loadComments(): Promise<void> {
  commentsError.value = '';
  try {
    comments.value = await fetchReviewComments(reviewId);
  } catch {
    // 保留已有列表（若之前成功加载过），同时明确报错，不伪装成「还没有评审建议」
    commentsError.value = '评论加载失败';
  }
}

/** 影响面接口恒 200：null 是后端合成的「尚未计算」（业务状态，不是错误）；网络/5xx 才进 impactError */
async function loadImpact(): Promise<void> {
  impactError.value = '';
  const d = detail.value;
  // 防御：详情尚未加载成功时没有 projectId/revision，不发请求也不报「影响面加载失败」
  // （页面此时被 loadError/loading 覆盖，重试入口也不会出现）。
  if (!d) { impactLoading.value = false; return; }
  impactLoading.value = true;
  try {
    impact.value = await fetchCommitImpact(d.review.projectId, d.review.revision);
  } catch {
    impact.value = null;
    impactError.value = '影响面加载失败';
  } finally {
    impactLoading.value = false;
  }
}

/** 当前用户 id：`mine` 的服务端过滤与按钮显隐都要用它（角色已在 App.vue 侧缓存） */
async function loadMe(): Promise<void> {
  meError.value = '';
  try {
    await ensureAuthState();
    myId.value = (await api.get<{ id: number }>('/auth/me')).data.id ?? null;
  } catch {
    myId.value = null;
    meError.value = '当前用户信息加载失败，无法判断你的评审权限';
  }
}

/**
 * 评论提交的**唯一出口**：锚点输入框（点「在这一行写评论」）与逐行评论表单（N-6 的
 * 「文件 + 行号 + 正文」小表单）都走这里，两处各写一份 addReviewComment 必然漂移。
 * 只发 path/line/body：作者与 source/engine 由服务端决定（whitelist 也会剥掉多余字段）。
 */
async function postComment(target: { path?: string; line?: number }, body: string): Promise<boolean> {
  // 防御：分享只读模式没有任何评论入口；即使将来有人误接按钮，也不向服务端发写请求。
  if (shareMode.value) {
    opError.value = '分享链接仅可查看，不能发表评论';
    return false;
  }
  opError.value = '';
  try {
    await addReviewComment(reviewId, { path: target.path, line: target.line, body });
    await loadComments();
    return true;
  } catch {
    opError.value = '评论提交失败';
    return false;
  }
}

/** 手动写行级评论表单 / AI 意见「评论」按钮的提交：表单自己带正文，直接落库；整体评论无锚点 */
async function submitAtTarget(target: { path?: string; line?: number; body: string }): Promise<void> {
  await postComment(target, target.body);
}

/**
 * diff 行尾「＋」的内联编辑器提交：成功返回 true（编辑器收起），失败返回 false
 * （保留用户输入）——是否保留输入由 DiffViewer 根据这个布尔值决定。
 */
async function submitLineComment(target: { path: string; line: number; body: string }): Promise<boolean> {
  return postComment(target, target.body);
}

/**
 * 采纳 AI 意见（OPT-02）：评论组件在编辑框里只读引用 AI 原文，并收集可选的采纳评论，
 * 组合成「采纳自 AI（引擎）：原文 + 采纳评论」的正文后交这里提交；写入一条属于当前用户的
 * 人工评论并返回是否成功（评论组件据此决定是否收起编辑框）。
 * 「已采纳」由评论组件按「同锚点 + 同前缀」判定，不新增服务端状态。
 */
async function adoptAi(c: ReviewComment, body: string): Promise<boolean> {
  const ok = await postComment(
    { path: c.path ?? undefined, line: c.line ?? undefined },
    body,
  );
  if (ok) ElMessage.success('已采纳');
  return ok;
}

function onAiFilter(value: AiSeverityFilter): void {
  aiFilter.value = value;
}

function ignoreAi(c: ReviewComment): void {
  aiIgnored.value = new Set([...aiIgnored.value, c.id]);
}

/** 编辑自己的人工评论：权限与终态由服务端判定，403 / 409 文案原样回显；返回是否成功 */
async function updateComment(input: { id: number; body: string }): Promise<boolean> {
  opError.value = '';
  try {
    await updateReviewComment(reviewId, input.id, input.body);
    await loadComments();
    return true;
  } catch (e) {
    opError.value = responseMessage(e, '编辑失败');
    return false;
  }
}

/** 行内编辑的回调形状（DiffViewer 只需 id + body） */
function updateInlineComment(id: number, body: string): Promise<boolean> {
  return updateComment({ id, body });
}

/** 删除自己的人工评论：二次确认后硬删除；返回是否删除成功（行内与底部共用） */
async function removeComment(c: ReviewComment): Promise<boolean> {
  try {
    await ElMessageBox.confirm('删除后不可恢复，确认删除这条评审建议？', '删除评审建议', {
      confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning',
    });
  } catch {
    return false; // 用户取消
  }
  opError.value = '';
  try {
    await deleteReviewComment(reviewId, c.id);
    await loadComments();
    return true;
  } catch (e) {
    opError.value = responseMessage(e, '删除失败');
    return false;
  }
}

/**
 * 评论定位：只把目标交给变更文件面板预检。**页面滚顶只在定位成功后执行**——
 * 文件缺失/无文本差异/行不可见时保持当前视图，仅提示原因（D1）。
 */
function locateComment(target: { path: string; line: number }): void {
  locateTarget.value = { ...target, nonce: ++locateNonce };
}

function onLocated(): void {
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function onLocateMissed(message: string): void {
  ElMessage.warning(message);
}

/** 服务端拒绝原因优先（与表态同一口径：本地措辞与服务端原因各自表述会让人对不上规则） */
function responseMessage(e: unknown, fallback: string): string {
  const msg = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
  return msg || fallback;
}

/**
 * 表态的唯一出口（multi-reviewer-consensus）：通过/驳回各一枚按钮，确认框可附一条整体评论
 * （留空就不带 comment）。403/409 的服务端文案（「仅被指派评审人可操作」「已表态过，不可
 * 重复表态」「状态不允许该流转」）经 `response.data.message` 原样回显，不做本地二次文案——
 * 本地措辞与服务端拒绝原因一旦各自表述，用户就无法对上哪条规则拦了他。
 */
async function doVote(to: 'approved' | 'rejected'): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt('可附整体评论（可留空）', to === 'approved' ? '通过' : '驳回', {
      confirmButtonText: to === 'approved' ? '通过' : '驳回',
      cancelButtonText: '取消',
      inputType: 'textarea',
    });
    voting.value = true;
    await transitionReview(reviewId, to, value?.trim() || undefined);
    // OPT-03：表态弹窗可附带整体评论（服务端同事务写入），必须连评论一起刷新，否则新评论不显示
    await Promise.all([loadDetail(), loadComments()]);
  } catch (e) {
    if (e === 'cancel' || e === 'close') return;   // 用户取消确认框
    const msg = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
    ElMessage.error(msg || '表态失败');
  } finally {
    voting.value = false;
  }
}

// —— 转派（review-delegation）：当前评审人把自己换成可访问本项目的其他用户 ——
const delegateOpen = ref(false);
const delegatePick = ref<number | null>(null);
const candidateOptions = ref<DelegationCandidate[]>([]);
const candidateLoading = ref(false);
/** 至少完成过一次搜索（用于区分「还没搜」与「搜了但没有候选」的空态） */
const candidateSearched = ref(false);
const delegating = ref(false);
let candidateTimer: ReturnType<typeof setTimeout> | null = null;

/** 打开选人框即预取一页候选（不带关键字 = 前 N 个），并清掉上一次的选择 */
function openDelegate(): void {
  delegatePick.value = null;
  candidateOptions.value = [];
  candidateSearched.value = false;
  delegateOpen.value = true;
  onSearchCandidates('');
}

/** 候选远程搜索（300ms 防抖）；停用 / customizer / 自己 / 当前名单的过滤都在服务端 */
function onSearchCandidates(q: string): void {
  if (candidateTimer) clearTimeout(candidateTimer);
  candidateTimer = setTimeout(async () => {
    candidateLoading.value = true;
    try {
      candidateOptions.value = await fetchDelegationCandidates(reviewId, q.trim());
    } catch {
      candidateOptions.value = [];
    } finally {
      candidateLoading.value = false;
      candidateSearched.value = true;
    }
  }, 300);
}

/**
 * 转派的唯一出口：只发目标 userId（转派人由服务端从 session 取）。服务端拒绝原因
 * （「仅被指派评审人可操作」「已表态过，不可转派」「目标用户已停用」等）经 opError 原样回显，
 * 不做本地二次文案；成功后用响应里的最新详情刷新（名单已更新，表决按钮随 assigneeIds 变化自然消失）。
 */
async function doDelegate(): Promise<void> {
  if (delegatePick.value === null) return;
  opError.value = '';
  delegating.value = true;
  try {
    await delegateReview(reviewId, delegatePick.value);
    delegateOpen.value = false;
    await loadDetail();
    ElMessage.success('已转派');
  } catch (e) {
    opError.value = responseMessage(e, '转派失败');
  } finally {
    delegating.value = false;
  }
}
</script>

<style scoped>
/* 分区间距：评审进度卡后的 alert 与三张内容卡依次下移（Task 9 ProjectDetailView 同款口径） */
.gap { margin-top: var(--kb-space-3); }
.op-error { margin-top: var(--kb-space-2); }   /* 原内联 margin-top:6px 迁移，就近取 8px 令牌 */
.share-banner { margin-bottom: var(--kb-space-2); }
.section-title { margin: 0 0 var(--kb-space-2); color: var(--kb-text-secondary); font-size: 13px; }
/* AI 引擎切换条：与下方 AI 意见区同一组的「操作面」，浅底横条与页面其它工具条同款视觉 */
.ai-bar { display: flex; align-items: center; gap: 10px; padding: 6px 10px; margin-bottom: 8px;
  border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); background: var(--kb-bg-subtle); }
.ai-bar-label { color: var(--kb-text-secondary); font-size: 13px; }
.loc { color: var(--kb-text-tertiary); font-size: 12px; }
.ai-batch-notice { margin-bottom: var(--kb-space-2); }
/* 提交说明保留换行（svn log 常见多行），不压缩空白 */
.commit-msg { margin: 0; font-family: inherit; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
/* 底部表态条：按钮右对齐，与页头操作区的视觉权重一致，但不再占用首屏 */
.vote-bar { display: flex; justify-content: flex-end; align-items: center; gap: 8px; }
/* 转派选人框：说明一行 + 通栏搜索下拉 */
.delegate-hint { margin-bottom: var(--kb-space-2); }
.delegate-select { width: 100%; }
</style>
