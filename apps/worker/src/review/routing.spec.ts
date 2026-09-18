import { describe, expect, it } from 'vitest';
import { routeReviewers, type RouteRow } from './routing';

/**
 * 评审人路由规则引擎（纯函数，design §3.3）。
 *
 * 语义要点（本文件即契约）：
 * - 逐条按 `priority` 升序匹配，**首个命中的规则**决定评审人；多个文件命中多条规则时仍是
 *   「优先级最高的那一条」——**不做人员并集**（并集会让指派人随改动文件数爆炸）；
 * - `priority` 平局时保持调用方给的顺序（调用方的 SQL 是 `ORDER BY priority, id`，
 *   故等价于「按 id 升序稳定」）；
 * - 都不命中 → `null`（调用方回落到项目默认评审人）；
 * - 命中但规则的 `reviewerIds` 为空数组 → 返回 `[]`（**区别于 `null`**：这是「明确指派给零人」，
 *   不该被当成「没配路由」而回落到项目默认评审人）。
 */

const rule = (pattern: string, reviewerIds: number[], priority: number): RouteRow => ({ pattern, reviewerIds, priority });

/** 平局规则的 id 序：`routeReviewers` 不读 id，靠调用方传入顺序表达（见文件头） */
const byPriorityThenId = (routes: RouteRow[]): RouteRow[] => [...routes];

describe('routeReviewers：按 priority 首命中，不做并集', () => {
  it('单条规则命中：driver/** + [driver/a.c] → 该规则的人', () => {
    expect(routeReviewers([rule('driver/**', [1, 2], 10)], ['driver/a.c'])).toEqual([1, 2]);
  });

  it('首命中优先：A(priority 1，不命中) / B(priority 2，命中) / C(priority 3，也命中) → 取 B', () => {
    const routes = byPriorityThenId([
      rule('app/**', [3, 3], 1),
      rule('driver/**', [1, 2], 2),
      rule('driver/a.c', [9], 3),
    ]);

    // spec `code-review-workflow` 场景「路由命中」：命中即指派给规则指定的人，且只认第一条
    expect(routeReviewers(routes, ['driver/a.c'])).toEqual([1, 2]);
  });

  it('priority 平局按 id 升序稳定：两条都命中时取先到的那条', () => {
    const first = rule('driver/**', [1], 100);
    const second = rule('driver/a.c', [2], 100);

    expect(routeReviewers(byPriorityThenId([first, second]), ['driver/a.c'])).toEqual([1]);
    // 传入顺序反过来 → 命中的就是另一条：证明平局由「id 升序」而非某种隐式偏好决定
    expect(routeReviewers(byPriorityThenId([second, first]), ['driver/a.c'])).toEqual([2]);
  });

  it('都不命中 → null（调用方回落到 projects.default_reviewer_ids）', () => {
    expect(routeReviewers([rule('app/**', [1], 1)], ['driver/a.c'])).toBeNull();
  });

  it('多个文件命中多条规则 → 仍是「优先级最高的一条」，不做并集', () => {
    const routes = byPriorityThenId([
      rule('app/**', [7], 5),
      rule('driver/**', [1, 2], 2),
      rule('docs/**', [8], 1),
    ]);

    // docs 的 priority 最小且命中 → 只指派 [8]；不得出现 [1,2,7,8] 这类并集
    expect(routeReviewers(routes, ['app/a.c', 'driver/b.c', 'docs/c.md'])).toEqual([8]);
  });

  it('空 routes 或空 files → null（无规则 / 无变更都不该凭空指派）', () => {
    expect(routeReviewers([], ['driver/a.c'])).toBeNull();
    expect(routeReviewers([rule('driver/**', [1], 1)], [])).toBeNull();
    expect(routeReviewers([], [])).toBeNull();
  });

  it('reviewerIds 为空数组的规则视为命中但指派为空 → 返回 []（区别于 null）', () => {
    expect(routeReviewers([rule('driver/**', [], 1)], ['driver/a.c'])).toEqual([]);
    // 空 pattern（= 整个项目）同样按「命中」处理
    expect(routeReviewers([rule('', [], 1)], ['anything.c'])).toEqual([]);
  });
});
