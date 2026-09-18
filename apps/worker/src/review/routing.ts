import { matchPath } from '@kb/shared';

/**
 * 评审人路由规则引擎（design §3.3）。**纯函数**：不碰 IO，规则由调用方从
 * `review_routes` 读出后传入（`{pattern, reviewerIds, priority}`，无 id）。
 *
 * 与订阅过滤共用 `@kb/shared` 的 `matchPath`：同一条 pattern 在「通知」与「自动建评审」
 * 两处必须是**同一个解释**，否则「订阅命中但没指派评审」这类偏差会在生产里长期静默。
 */
export interface RouteRow {
  pattern: string;
  reviewerIds: number[];
  priority: number;
}

/**
 * 按 `priority` 升序逐条匹配，**首个命中的规则**决定评审人。
 *
 * - **不做人员并集**：多个文件命中多条规则时仍只取优先级最高的那一条。并集会让指派人随
 *   一次提交改动的目录数爆炸（改 5 个目录 = 5 组人全被指派），而路由规则的用途恰恰是
 *   「这类改动归谁看」，不是「所有相关的人都拉进来」。
 * - **都不命中 → `null`**：调用方据此回落到 `projects.default_reviewer_ids`。
 * - **命中但 `reviewerIds` 为空数组 → `[]`**：语义是「这条规则明确指派给零人」，与
 *   `null`（没配路由）不同，**不得**被调用方合并处理。
 * - **平局稳定**：`priority` 相同时保持入参顺序。调用方的 SQL 是 `ORDER BY priority, id`，
 *   故等价于「同优先级按 id 升序取先到者」。这里靠 `Array.prototype.sort` 的稳定性实现，
 *   不额外读 id（`RouteRow` 里也没有 id）——排序键只有 priority，不要往里加次级比较。
 */
export function routeReviewers(routes: RouteRow[], relPaths: string[]): number[] | null {
  if (routes.length === 0 || relPaths.length === 0) return null;
  const ordered = [...routes].sort((a, b) => a.priority - b.priority);
  for (const r of ordered) {
    if (relPaths.some((p) => matchPath(r.pattern, p))) return [...r.reviewerIds];
  }
  return null;
}
