<template>
  <div class="kb-page">
    <PageHeader title="评审详情">
      <template #actions>
        <el-button link @click="goBack">← 返回</el-button>
        <template v-if="detail">
          <el-tag>{{ detail.review.revision }}</el-tag>
          <el-tag :type="STATUS_TAG[detail.review.status] ?? 'info'">{{ statusLabel(detail.review.status) }}</el-tag>
        </template>
        <!-- 客户端显隐**只是体验**：服务端对每一笔评审独立判定「非指派 → 403 仅被指派评审人可操作」
             （admin 也不例外），前端隐藏按钮只是不给出一个必然失败的按钮，不作为鉴权依据。
             1.2 后流转词表只收 approved/rejected（无「开始」语义），表态即投票。 -->
        <template v-if="detail && vote.canVote">
          <el-button type="success" :loading="voting" @click="doVote('approved')">通过</el-button>
          <el-button type="danger" :loading="voting" @click="doVote('rejected')">驳回</el-button>
        </template>
        <span v-else-if="detail && !vote.canVote && vote.reason" class="loc">{{ vote.reason }}</span>
      </template>
    </PageHeader>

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

    <el-alert v-if="loadError" type="error" :title="loadError" :closable="false" show-icon />
    <el-alert v-if="opError" type="error" :title="opError" :closable="false" show-icon class="op-error" />

    <template v-if="detail">
      <!-- 变更文件 + 差异合并为一个面板（原始需求：文件可点击，点开后左右分栏显示新旧文件、带行号）。
           面板自取 /reviews/:id/files 与 /file-diff（读库为主，api 容器不必可达源库），
           清单/单文件的降级在面板内部各自呈现，与影响面互不遮蔽。 -->
      <div class="kb-card gap">
        <div class="section-title">变更文件</div>
        <ReviewFilesPanel :review-id="reviewId" />
      </div>

      <!-- 影响面：**接口恒 200**（impact 为 null 即后端合成的「尚未计算」），是业务状态不是错误 -->
      <div class="kb-card gap">
        <div class="section-title">影响面</div>
        <el-alert v-if="impactState === 'unavailable'" type="info" :closable="false" show-icon title="影响面尚未计算" />
        <el-skeleton v-else-if="impactState === 'loading'" :rows="3" animated />
        <ImpactPanel v-else :impact="impact" />
      </div>

      <!-- 行级评论锚点：点「在这一行写评论」打开输入框并带上 {path, line} -->
      <div class="kb-card gap">
        <div class="section-title">意见</div>
        <el-alert v-if="aiNotice" type="info" :closable="false" show-icon class="ai-batch-notice" :title="aiNotice" />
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
        <div v-if="anchor" class="composer">
          <span class="anchor-hint">{{ anchor.path }}#L{{ anchor.line }}</span>
          <el-input v-model="commentBody" type="textarea" :rows="2" placeholder="对这一行的意见…" />
          <div class="composer-actions">
            <el-button type="primary" size="small" :disabled="!commentBody.trim()" @click="submitComment">提交评论</el-button>
            <el-button size="small" @click="anchor = null">取消</el-button>
          </div>
        </div>
        <ReviewCommentList :comments="comments" :files="detail.changedFiles" :ai-empty-text="aiEmptyText"
          @anchor="openComposer" @comment="submitAtTarget" />
      </div>
    </template>

    <el-skeleton v-else-if="loading" :rows="6" animated />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useRoute, useRouter } from 'vue-router';
import {
  addReviewComment, api, fetchCommitImpact, fetchReview, fetchReviewComments,
  rerunAiReview, transitionReview, type AiEngineName, type CommitImpact,
  type ReviewComment, type ReviewDetail,
} from '../api';
import ImpactPanel from '../components/ImpactPanel.vue';
import PageHeader from '../components/PageHeader.vue';
import ReviewCommentList from '../components/ReviewCommentList.vue';
import ReviewFilesPanel from '../components/ReviewFilesPanel.vue';
import { authState, ensureAuthState } from '../auth-state';
import { aiBatchNotice, canVoteReview, impactSectionState, statusLabel, verdictProgress, voteAvailability } from './review-view-model';

const STATUS_TAG: Record<string, string> = { pending: 'warning', reviewing: '', approved: 'success', rejected: 'danger' };

const route = useRoute();
const router = useRouter();
const reviewId = Number(route.params.id);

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
const myId = ref<number | null>(null);
const anchor = ref<{ path: string; line: number } | null>(null);
const commentBody = ref('');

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

onMounted(async () => {
  await Promise.all([loadDetail(), loadComments(), loadImpact(), loadMe()]);
});

onUnmounted(() => clearTimeout(aiPollTimer));

// —— AI 引擎切换（admin）：换引擎重跑做准确度对比 ——
const isAdmin = computed(() => authState.role === 'admin');
const aiEngine = ref<AiEngineName>('llm-rag');
const aiRerunning = ref(false);
let aiPollTimer: ReturnType<typeof setTimeout> | undefined;

/** 默认选中这笔评审上次用的引擎（null——从未跑过——保持 llm-rag） */
watch(() => detail.value?.review.aiEngine, (e) => {
  if (e === 'llm-rag' || e === 'claude-headless') aiEngine.value = e;
});

/**
 * 重新初审：服务端重置 ai_state 后入队（202）。此后轮询刷新——claude CLI 一次跑几十秒，
 * 5s 一次、最多 24 次（2 分钟）；ai_state 离开 pending 即收手（判断是泛化的
 * !== 'pending'，done/partial/unavailable 等任何非 pending 值都停）。
 * 到点仍未出结果就停在「按钮可再点」状态，用户手动刷新也能看到（评论列表独立于轮询）。
 */
async function rerunAi(): Promise<void> {
  opError.value = '';
  try {
    await rerunAiReview(reviewId, aiEngine.value);
  } catch (e) {
    const status = (e as { response?: { status?: number } }).response?.status;
    opError.value = status === 403 ? '仅管理员可重新初审' : '重新初审提交失败';
    return;
  }
  ElMessage.success(`已提交（${aiEngine.value}），初审进行中，稍候自动刷新`);
  aiRerunning.value = true;
  pollAi(24);
}

function pollAi(attempts: number): void {
  clearTimeout(aiPollTimer);
  if (attempts <= 0) { aiRerunning.value = false; return; }
  aiPollTimer = setTimeout(async () => {
    await Promise.all([loadDetail(), loadComments()]);
    if (detail.value?.review.aiState !== 'pending') { aiRerunning.value = false; return; }
    pollAi(attempts - 1);
  }, 5_000);
}

async function loadDetail(): Promise<void> {
  loading.value = true;
  try {
    detail.value = await fetchReview(reviewId);
  } catch {
    loadError.value = '评审详情加载失败';
  } finally {
    loading.value = false;
  }
}

async function loadComments(): Promise<void> {
  try {
    comments.value = await fetchReviewComments(reviewId);
  } catch {
    comments.value = [];
  }
}

/** 影响面接口恒 200：null 是后端合成的「尚未计算」（业务状态，不是错误） */
async function loadImpact(): Promise<void> {
  impactLoading.value = true;
  try {
    impact.value = await fetchCommitImpact(detail.value!.review.projectId, detail.value!.review.revision);
  } catch {
    impact.value = null;
  } finally {
    impactLoading.value = false;
  }
}

/** 当前用户 id：`mine` 的服务端过滤与按钮显隐都要用它（角色已在 App.vue 侧缓存） */
async function loadMe(): Promise<void> {
  try {
    await ensureAuthState();
    myId.value = (await api.get<{ id: number }>('/auth/me')).data.id ?? null;
  } catch {
    myId.value = null;
  }
}

function openComposer(target: { path: string; line: number }): void {
  anchor.value = target;
  commentBody.value = '';
}

/**
 * 评论提交的**唯一出口**：锚点输入框（点「在这一行写评论」）与逐行评论表单（N-6 的
 * 「文件 + 行号 + 正文」小表单）都走这里，两处各写一份 addReviewComment 必然漂移。
 * 只发 path/line/body：作者与 source/engine 由服务端决定（whitelist 也会剥掉多余字段）。
 */
async function postComment(target: { path?: string; line?: number }, body: string): Promise<boolean> {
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

async function submitComment(): Promise<void> {
  if (!anchor.value || !commentBody.value.trim()) return;
  if (!(await postComment(anchor.value, commentBody.value))) return;
  anchor.value = null;
  commentBody.value = '';
}

/** 逐行评论表单的提交（N-6）：表单自己带正文，直接落库，不经过上面的锚点输入框 */
async function submitAtTarget(target: { path: string; line: number; body: string }): Promise<void> {
  await postComment(target, target.body);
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
    await loadDetail();
  } catch (e) {
    if (e === 'cancel' || e === 'close') return;   // 用户取消确认框
    const msg = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
    ElMessage.error(msg || '表态失败');
  } finally {
    voting.value = false;
  }
}
</script>

<style scoped>
/* 分区间距：评审进度卡后的 alert 与三张内容卡依次下移（Task 9 ProjectDetailView 同款口径） */
.gap { margin-top: var(--kb-space-3); }
.op-error { margin-top: var(--kb-space-2); }   /* 原内联 margin-top:6px 迁移，就近取 8px 令牌 */
.section-title { margin: 0 0 var(--kb-space-2); color: var(--kb-text-secondary); font-size: 13px; }
/* AI 引擎切换条：与下方 AI 意见区同一组的「操作面」，浅底横条与页面其它工具条同款视觉 */
.ai-bar { display: flex; align-items: center; gap: 10px; padding: 6px 10px; margin-bottom: 8px;
  border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); background: var(--kb-bg-subtle); }
.ai-bar-label { color: var(--kb-text-secondary); font-size: 13px; }
.loc { color: var(--kb-text-tertiary); font-size: 12px; }
.composer { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); padding: 8px; margin-bottom: 8px; }
.anchor-hint { color: var(--kb-text-secondary); font-size: 12px; }
.composer-actions { margin-top: 6px; display: flex; gap: 8px; }
.ai-batch-notice { margin-bottom: var(--kb-space-2); }
</style>
