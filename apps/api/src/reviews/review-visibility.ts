import { HttpException, HttpStatus } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { canAccess, type Viewer } from '@kb/kb-core';

/**
 * 评审可见性判定（review-delegation）——所有评审读面与写面的唯一口径。
 *
 * 两类评审两种规则：
 * - **未转派评审**（`review_delegations` 无行）：项目级可见（`canAccess`，admin 直放），逐字沿用现状；
 * - **转派评审**（有过至少一次转派）：仅**历任转派人（from ∪ to）∪ 当前全部评审人 ∪ admin** 可见，
 *   **不再叠加项目白名单**——被转派人之后被移出项目白名单仍可见、可评审（评审参与关系独立于
 *   项目白名单，避免评审卡死），项目内其他成员则看不到。
 *
 * 「不可见」与「项目不可见」同形：404 `项目不存在`（防枚举）。评审行不存在时**放行**，
 * 让「评审不存在」的 404 语义留给既有服务层（与改造前的 `assertReviewVisible` 一致）。
 */
export async function canViewReview(ds: DataSource, viewer: Viewer, reviewId: number): Promise<boolean> {
  if (viewer.role === 'admin') return true;
  const rows = (await ds.query(
    `SELECT r.project_id,
            EXISTS (SELECT 1 FROM review_delegations d WHERE d.review_id = r.id) AS delegated,
            $2::int4 = ANY(r.assignee_ids) AS is_assignee,
            EXISTS (SELECT 1 FROM review_delegations d
                     WHERE d.review_id = r.id AND (d.from_user_id = $2 OR d.to_user_id = $2)) AS is_delegator
       FROM reviews r WHERE r.id = $1`,
    [reviewId, viewer.id],
  )) as Array<{ project_id: number | string; delegated: boolean; is_assignee: boolean; is_delegator: boolean }>;
  const row = rows[0];
  if (!row) return true;
  if (row.delegated) return row.is_assignee || row.is_delegator;
  return canAccess(ds, viewer, Number(row.project_id));
}

/** 不可见 → 404 `项目不存在`（与 ProjectAccessGuard / ProjectsService.get 的未授权文案逐字一致） */
export async function assertReviewVisible(ds: DataSource, viewer: Viewer, reviewId: number): Promise<void> {
  if (await canViewReview(ds, viewer, reviewId)) return;
  throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
}

// ---------------------------------------------------------------------------
// SQL 片段：把同一条规则带进批量查询（列表 / 历史页），避免「逐行 canViewReview」的 N+1。
// 片段只对非 admin 拼接——admin 全量可见，不加任何片段（与 visibleProjectIds 的 null 哨兵同口径）。
// ---------------------------------------------------------------------------

/** 该评审是否转派过（可见性分叉的唯一开关） */
const delegated = (a: string): string => `EXISTS (SELECT 1 FROM review_delegations d WHERE d.review_id = ${a}.id)`;

/** 是否参与人：当前评审人 或 历任转派人/被转派人 */
const participant = (a: string, p: string): string =>
  `(${p}::int4 = ANY(${a}.assignee_ids)
    OR EXISTS (SELECT 1 FROM review_delegations d
                WHERE d.review_id = ${a}.id AND (d.from_user_id = ${p} OR d.to_user_id = ${p})))`;

/**
 * **项目内**的可见性片段：调用方已通过项目访问守卫（ProjectAccessGuard / canAccess），
 * 所以未转派评审恒可见，只需把转派评审收紧到参与人。`actorParam` 形如 `$3`。
 */
export function reviewVisibleInProjectSql(a: string, actorParam: string): string {
  return `(NOT ${delegated(a)} OR ${participant(a, actorParam)})`;
}

/**
 * **跨项目列表**的可见性片段（GET /reviews）：未转派评审按可见项目集 `$projectParam::int[]` 过滤
 * （现状逐字保留），转派评审改按参与关系、**不再叠加**项目白名单（D8）。两组各带自己的开关，
 * 使「未转派 ∧ 项目不可见」与「转派 ∧ 非参与人」都为假。
 */
export function reviewVisibleInListSql(a: string, projectParam: string, actorParam: string): string {
  return `((${delegated(a)} AND ${participant(a, actorParam)})
        OR (NOT ${delegated(a)} AND ${a}.project_id = ANY(${projectParam}::int[])))`;
}
