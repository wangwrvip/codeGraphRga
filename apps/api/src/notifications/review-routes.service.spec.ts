import { describe, expect, it } from 'vitest';
import { ReviewRoutesService } from './review-routes.service';

const actor = { id: 2, username: 'padmin', role: 'user' } as never;

/** 内存 fake：routes 行 {project_id,pattern,reviewer_ids,priority}；audits 记 sync_events 插入。
 *  路由键取自服务实际 SQL 原文（list/requireProject/requireUsers/DELETE/INSERT 与 writeAudit 的 INSERT）。 */
function makeDs(init: Array<{ pattern: string; reviewerIds: number[]; priority: number }>, users: number[]) {
  const routes = init.map((r) => ({ project_id: 1, pattern: r.pattern, reviewer_ids: r.reviewerIds, priority: r.priority }));
  const audits: Array<Record<string, unknown>> = [];
  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    if (sql.includes('FROM review_routes WHERE project_id')) {
      return routes.filter((r) => r.project_id === params[0]).sort((a, b) => a.priority - b.priority);
    }
    if (sql.includes('FROM projects WHERE id')) return [{ id: params[0] }];
    if (sql.includes('FROM users WHERE id = ANY')) {
      return (params[0] as number[]).filter((id) => users.includes(id)).map((id) => ({ id }));
    }
    if (sql.startsWith('DELETE FROM review_routes')) { routes.length = 0; return; }
    if (sql.startsWith('INSERT INTO review_routes')) {
      routes.push({ project_id: params[0], pattern: params[1], reviewer_ids: params[2], priority: params[3] });
      return;
    }
    if (sql.includes('sync_events')) {   // writeAudit 的 INSERT（kind/status/detail 参数序按 writeAudit 实现核对）
      audits.push({ project_id: params[0], kind: params[1], status: params[2], detail: JSON.parse(String(params[3])) });
      return;
    }
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  return {
    routes, audits,
    query: exec,
    transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>): Promise<T> => fn({ query: exec }),
  } as never;
}
const makeSvc = (d: ReturnType<typeof makeDs>) => new ReviewRoutesService(d as never);

describe('ReviewRoutesService.replace 审计（task 2.1）', () => {
  it('整体替换写 kind=review-routes/status=ok：actor 三字段 + added/removed 摘要', async () => {
    const d = makeDs([{ pattern: 'legacy/**', reviewerIds: [7], priority: 1 }], [7, 8]);
    await makeSvc(d).replace(1, [{ pattern: 'app/**', reviewerIds: [8], priority: 1 }], actor);
    expect(d.audits).toHaveLength(1);
    expect(d.audits[0]).toMatchObject({ project_id: 1, kind: 'review-routes', status: 'ok' });
    expect(d.audits[0].detail).toMatchObject({
      action: 'replace',
      actor: { id: 2, username: 'padmin', role: 'user' },
      added: [{ pattern: 'app/**', reviewerIds: [8], priority: 1 }],
      removed: [{ pattern: 'legacy/**', reviewerIds: [7], priority: 1 }],
    });
  });
  it('按行 diff：仅 reviewerIds 变化的行 old 进 removed、new 进 added；未变行两侧皆无', async () => {
    const d = makeDs([
      { pattern: 'same/**', reviewerIds: [7], priority: 1 },
      { pattern: 'chg/**', reviewerIds: [7], priority: 2 },
    ], [7, 8]);
    await makeSvc(d).replace(1, [
      { pattern: 'same/**', reviewerIds: [7], priority: 1 },
      { pattern: 'chg/**', reviewerIds: [8], priority: 2 },
    ], actor);
    const detail = d.audits[0].detail as { added: Array<{ pattern: string }>; removed: Array<{ pattern: string }> };
    expect(detail.added.map((r) => r.pattern)).toEqual(['chg/**']);
    expect(detail.removed.map((r) => r.pattern)).toEqual(['chg/**']);
  });
  it('detail 键严格等于白名单，且不含敏感字样', async () => {
    const d = makeDs([], [7]);
    await makeSvc(d).replace(1, [{ pattern: 'a/**', reviewerIds: [7], priority: 1 }], actor);
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'added', 'removed']);
    expect(JSON.stringify(d.audits[0].detail)).not.toMatch(/password|token|cred/i);
  });
});
