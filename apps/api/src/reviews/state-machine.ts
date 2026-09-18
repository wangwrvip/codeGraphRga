import type { ReviewEntity } from '@kb/db';
import type { ReviewStatus } from '@kb/shared';

/**
 * 评审状态机的**纯函数**部分：不碰 IO，也不做权限判断（权限在 ReviewsService）。
 *
 * 状态图（design：pending → reviewing → approved/rejected，且 pending 可**直接终审**）：
 *
 *     pending ──▶ reviewing ──▶ approved
 *        │            └──────▶ rejected
 *        └────────────────────▶ approved / rejected
 *
 * `approved` / `rejected` 是终态：终态不再接受任何流转（重复提交由服务层映射成 409）。
 */

/** 可流转到的目标值：运行时白名单与类型同源，避免 DTO 校验与类型两处硬编码漂移 */
export const TRANSITION_TARGETS = ['reviewing', 'approved', 'rejected'] as const;

export type TransitionTarget = (typeof TRANSITION_TARGETS)[number];

/** 终态：`decided_at` / `decided_by` 只在到达终态时落库 */
const TERMINAL_TARGETS: readonly TransitionTarget[] = ['approved', 'rejected'];

/** 状态 → 允许的目标集合。表里没有的（即终态）一律拒绝 */
const ALLOWED: Record<ReviewStatus, readonly TransitionTarget[]> = {
  pending: TRANSITION_TARGETS,
  reviewing: ['approved', 'rejected'],
  approved: [],
  rejected: [],
};

/** 允许的流转：pending→reviewing|approved|rejected；reviewing→approved|rejected；终态→任何（拒绝） */
export function canTransition(from: ReviewStatus, to: TransitionTarget): boolean {
  return ALLOWED[from]?.includes(to) ?? false;
}

/** 目标是否为终审 */
export function isTerminalTarget(to: TransitionTarget): boolean {
  return TERMINAL_TARGETS.includes(to);
}

/**
 * 依次落 status/decided_at/decided_by 的补丁（纯函数）。
 *
 * 未终审（`to === 'reviewing'`）**不写** `decided_at`/`decided_by`：那是「谁在何时定的稿」，
 * 中间态还没有这个语义；提前落值会让「已评审中」看起来像已经有人拍板。
 *
 * `from` 参与签名是为了与 `canTransition` 的调用点成对（读起来是「从哪到哪」），
 * 补丁内容只取决于 `to`：非法组合由 `canTransition` 挡在调用点之前。
 */
export function transitionPatch(
  from: ReviewStatus,
  to: TransitionTarget,
  actorId: number,
  at: Date,
): Partial<ReviewEntity> {
  void from;
  const patch: Partial<ReviewEntity> = { status: to };
  if (isTerminalTarget(to)) {
    patch.decidedAt = at;
    patch.decidedBy = actorId;
  }
  return patch;
}
