<template>
  <div>
    <div class="head">
      <el-button link @click="goBack">← 返回</el-button>
      <h2 style="margin: 0">评审详情</h2>
      <template v-if="detail">
        <el-tag>{{ detail.review.revision }}</el-tag>
        <el-tag :type="STATUS_TAG[detail.review.status] ?? 'info'">{{ statusLabel(detail.review.status) }}</el-tag>
      </template>
      <span style="flex: 1"></span>
      <!-- 客户端显隐**只是体验**：服务端对每一笔评审独立判定「非指派人且非 admin → 403」，
           前端隐藏按钮只是不给出一个必然失败的按钮，不作为鉴权依据。 -->
      <template v-if="detail && canOperate">
        <el-button v-if="detail.review.status === 'pending'" type="primary" @click="doTransition('reviewing')">开始评审</el-button>
        <el-button v-if="detail.review.status === 'reviewing'" type="success" @click="doTransition('approved')">通过</el-button>
        <el-button v-if="detail.review.status === 'reviewing'" type="danger" @click="doTransition('rejected')">驳回</el-button>
      </template>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" :closable="false" show-icon />
    <el-alert v-if="opError" type="error" :title="opError" :closable="false" show-icon style="margin-top: 6px" />

    <template v-if="detail">
      <!-- 变更文件 + 差异合并为一个面板（原始需求：文件可点击，点开后左右分栏显示新旧文件、带行号）。
           面板自取 /reviews/:id/files 与 /file-diff（读库为主，api 容器不必可达源库），
           清单/单文件的降级在面板内部各自呈现，与影响面互不遮蔽。 -->
      <div class="section-title">变更文件</div>
      <ReviewFilesPanel :review-id="reviewId" />

      <!-- 影响面：**接口恒 200**（impact 为 null 即后端合成的「尚未计算」），是业务状态不是错误 -->
      <div class="section-title">影响面</div>
      <el-alert v-if="impactState === 'unavailable'" type="info" :closable="false" show-icon title="影响面尚未计算" />
      <el-skeleton v-else-if="impactState === 'loading'" :rows="3" animated />
      <ImpactPanel v-else :impact="impact" />

      <!-- 行级评论锚点：点「在这一行写评论」打开输入框并带上 {path, line} -->
      <div class="section-title">意见</div>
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
    </template>

    <el-skeleton v-else-if="loading" :rows="6" animated />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  addReviewComment, api, fetchCommitImpact, fetchReview, fetchReviewComments,
  transitionReview, type CommitImpact, type ReviewComment, type ReviewDetail,
} from '../api';
import ImpactPanel from '../components/ImpactPanel.vue';
import ReviewCommentList from '../components/ReviewCommentList.vue';
import ReviewFilesPanel from '../components/ReviewFilesPanel.vue';
import { authState, ensureAuthState } from '../auth-state';
import { canOperateReview, impactSectionState, statusLabel } from './review-view-model';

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

const canOperate = computed(() => canOperateReview(detail.value?.review.assigneeIds ?? [], myId.value, authState.role));
const impactState = computed(() => impactSectionState({ loading: impactLoading.value, impact: impact.value }));
/** AI 意见区为空时的说明：`ai_state` 本身就说明了「是没跑还是跑不出来」 */
const aiEmptyText = computed(() => {
  const s = detail.value?.review.aiState;
  if (s === 'pending') return 'AI 初审尚未开始';
  if (s === 'running') return 'AI 初审进行中';
  if (s === 'unavailable') return 'AI 初审不可用（未配置引擎）';
  if (s === 'failed') return `AI 初审失败：${detail.value?.review.aiError ?? '原因未知'}`;
  return '暂无 AI 意见';
});

onMounted(async () => {
  await Promise.all([loadDetail(), loadComments(), loadImpact(), loadMe()]);
});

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

async function doTransition(to: 'reviewing' | 'approved' | 'rejected'): Promise<void> {
  opError.value = '';
  try {
    await transitionReview(reviewId, to);
    await loadDetail();
  } catch (e) {
    // 403 是权威判定（本页只是隐藏了按钮）；409 是并发下状态已被他人流转
    const status = (e as { response?: { status?: number } }).response?.status;
    opError.value = status === 403 ? '没有权限操作这笔评审' : status === 409 ? '状态已被他人流转，请刷新' : '操作失败';
  }
}
</script>

<style scoped>
.head { display: flex; align-items: center; gap: 10px; }
.section-title { margin: 14px 0 6px; color: #57606a; font-size: 13px; }
.composer { border: 1px solid #dcdfe6; border-radius: 4px; padding: 8px; margin-bottom: 8px; }
.anchor-hint { color: #57606a; font-size: 12px; }
.composer-actions { margin-top: 6px; display: flex; gap: 8px; }
</style>
