import { describe, expect, it, vi } from 'vitest';
import { pendingRemindRecipients, TimeoutProcessor } from './timeout.processor';

describe('pendingRemindRecipients（D6）', () => {
  it('差集收件人，保持 assignee 顺序', () => {
    expect(pendingRemindRecipients([3, 1, 2], [1])).toEqual([3, 2]);
  });
  it('全员已表态 → 空（静默跳过的前提）', () => {
    expect(pendingRemindRecipients([7, 8], [8, 7])).toEqual([]);
  });
  it('空名单 → 空', () => {
    expect(pendingRemindRecipients([], [])).toEqual([]);
  });
});

const ROW = { id: 21, project_id: 1, revision: 301, status: 'reviewing', assignee_ids: [7, 8, 9], project_name: 'p', disabled_at: null };

function makeProcessor(opts: { row?: typeof ROW; voted?: number[] } = {}) {
  const notified: Array<{ userIds: number[]; level?: string }> = [];
  const audits: unknown[] = [];
  const sqls: string[] = [];     // R24：记录交给 exec 的 SQL 文本（加性字段，既有用例不受影响）
  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    sqls.push(sql);
    if (sql.includes('FROM reviews r JOIN projects p')) return opts.row === undefined ? [ROW] : (opts.row ? [opts.row] : []);
    if (sql.includes('FROM review_verdicts')) return (opts.voted ?? []).map((user_id) => ({ user_id }));
    if (sql.includes("role='admin'") || sql.includes('role = $1')) return [{ id: 99 }];
    if (sql.includes('sync_events')) { audits.push(params); return []; }
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  const ds = { query: exec, transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>) => fn({ query: exec }) } as never;
  const notify = { notifyUsers: vi.fn(async (_pid: number, userIds: number[], payload: { level?: string }) => { notified.push({ userIds, level: payload.level }); }) };
  // TimeoutProcessor 构造按现有签名补足（除 ds/notify 外依赖以 {} as never 占位）
  const proc = new TimeoutProcessor({ ds, notify } as never);
  return { proc, notify, notified, audits, sqls };
}

describe('TimeoutProcessor remind/escalate', () => {
  it('remind：部分表态 → 只发未表态者（7,9），不触达已表态的 8', async () => {
    const p = makeProcessor({ voted: [8] });
    await p.proc.run(21, false);
    expect(p.notified.map((n) => n.userIds)).toEqual([[7, 9]]);
    expect(p.audits).toHaveLength(1);
  });
  it('remind：全员已表态且非终态（竞态窗口）→ 静默跳过，无通知无审计', async () => {
    const p = makeProcessor({ voted: [7, 8, 9] });
    await p.proc.run(21, false);
    expect(p.notify.notifyUsers).not.toHaveBeenCalled();
    expect(p.audits).toHaveLength(0);
  });
  it('remind：无人表态 → 全体 assignee（现状兼容）', async () => {
    const p = makeProcessor({ voted: [] });
    await p.proc.run(21, false);
    expect(p.notified.map((n) => n.userIds)).toEqual([[7, 8, 9]]);
  });
  it('escalate：仍发全平台 admin（99），不受表态影响', async () => {
    const p = makeProcessor({ voted: [8] });
    await p.proc.run(21, true);
    expect(p.notified.map((n) => n.userIds)).toEqual([[99]]);
  });
  it('终态评审 → 双分支都静默（既有守卫，防回归）', async () => {
    const p = makeProcessor({ row: { ...ROW, status: 'approved' }, voted: [8] });
    await p.proc.run(21, false);
    expect(p.notify.notifyUsers).not.toHaveBeenCalled();
  });
  it('停用项目：remind 与 escalate 皆不通知、不写审计、评审状态不变', async () => {
    for (const escalate of [false, true]) {
      const p = makeProcessor({ row: { ...ROW, disabled_at: new Date() }, voted: [8] });
      await p.proc.run(21, escalate);
      expect(p.notify.notifyUsers).not.toHaveBeenCalled();
      expect(p.audits).toHaveLength(0);
      expect(p.sqls.some((s) => s.includes('p.disabled_at'))).toBe(true);   // 投影契约：JOIN 查询确实要回了停用列
      expect(p.sqls.filter((s) => /UPDATE\s+reviews/i.test(s))).toEqual([]);   // 零 reviews 写入：既不写状态，也不写升级去重行
    }
  });
  it('未停用路径回归不变：remind 照常只催未表态者', async () => {
    const p = makeProcessor({ voted: [8] });
    await p.proc.run(21, false);
    expect(p.notified.map((n) => n.userIds)).toEqual([[7, 9]]);
  });
});
