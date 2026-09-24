import type { ReviewStatus } from '@kb/shared';

/**
 * 评审状态机的**纯函数**部分：不碰 IO，也不做权限判断（权限在 ReviewsService）。
 *
 * 多票共识（Design §3）：定稿不再由单次流转决定，而是「逐人表态 + 全票聚合」——
 * 每个被指派评审人各投一票（approved/rejected），聚合规则见 `aggregate`。
 * `pending` / `reviewing` 是中间态，`approved` / `rejected` 是终态（`isDecided`）。
 */

/** 可流转到的目标值（= 个人表态值）：运行时白名单与类型同源，避免 DTO 校验与类型两处硬编码漂移 */
export const TRANSITION_TARGETS = ['approved', 'rejected'] as const;

export type TransitionTarget = (typeof TRANSITION_TARGETS)[number];

/** 个人表态值：与 TransitionTarget 同词表（一次表态即投一票） */
export type ReviewVerdict = 'approved' | 'rejected';

/** 终态判定：`decided_at` / `decided_by` 只在聚合出终态时落库 */
export function isDecided(status: ReviewStatus): boolean {
  return status === 'approved' || status === 'rejected';
}

export interface AggregateInput {
  status: ReviewStatus;
  assigneeIds: number[];
  verdicts: Array<{ userId: number; verdict: ReviewVerdict }>;
}
export interface AggregateResult { status: ReviewStatus; decided: boolean; }

/** 聚合口径（Design §3）：任一驳回 → 立即 rejected；assignee 去重全员已表态且全 approved → approved；
 *  一票未到 → pending 首表态升 reviewing、reviewing 保持；表态按与 assignee_ids 的交集计。 */
export function aggregate(input: AggregateInput): AggregateResult {
  const assigneeSet = new Set(input.assigneeIds);
  const votes = input.verdicts.filter((v) => assigneeSet.has(v.userId));
  if (votes.some((v) => v.verdict === 'rejected')) return { status: 'rejected', decided: true };
  // 全票基数用去重人数：review_verdicts 有 UNIQUE(review_id,user_id)，votes 上限=去重人数；
  // 写侧不拒绝重复指派 id（如 [7,7]），按未去重基数比对会让该评审永久卡在 reviewing 无法终态
  if (assigneeSet.size > 0 && votes.length === assigneeSet.size) {
    return { status: 'approved', decided: true };
  }
  if (input.status === 'pending') return { status: 'reviewing', decided: false };
  return { status: input.status, decided: false };
}
