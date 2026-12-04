import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { ReviewQueues } from '../reviews/reviews.module';
import { NotificationsService } from './notifications.service';

const TOKEN = 'kbr_' + 'A'.repeat(43);
const URL = `http://192.168.9.77:8080/reviews/12?token=${TOKEN}`;
const REPORT = '评审编号：#12（r4156）\n审查结论：通过';

function legacy(titlePrefix = '评审报告邮件未发出：'): { title: string; body: string } {
  return {
    title: `${titlePrefix}代码 Review 报告：项目「fgv100」r4156 通过`,
    body: `收件人 a@b.c 的评审报告邮件未能发出（email 渠道重试耗尽：SMTP 535），请人工转达。\n\n${REPORT}\n\n查看详情：${URL}`,
  };
}

function makeService(handler: (sql: string, params: unknown[]) => unknown[]) {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => handler(sql, params));
  const add = vi.fn(async () => undefined);
  const service = new NotificationsService(
    { query } as unknown as DataSource,
    { notify: { add } } as unknown as ReviewQueues,
  );
  return { service, query, add };
}

describe('NotificationsService.list：canResend 映射', () => {
  it('结构化载荷优先；无载荷但旧正文可解析也为 true；其它通知 false', async () => {
    const legacyRow = legacy();
    const { service } = makeService((sql) => {
      if (sql.includes('count(*) OVER ()')) {
        return [
          { id: 1, title: '评审报告邮件未发出：t', body: 'b', link: null, level: 'info', read_at: null, created_at: new Date(), project_id: 7, has_resend_payload: true, total: '3' },
          { id: 2, ...legacyRow, link: null, level: 'info', read_at: null, created_at: new Date(), project_id: 7, has_resend_payload: false, total: '3' },
          { id: 3, title: '批次通知', body: 'b', link: null, level: 'info', read_at: null, created_at: new Date(), project_id: 7, has_resend_payload: false, total: '3' },
        ];
      }
      return [{ c: 3 }];
    });

    const page = await service.list(1, { page: 1, pageSize: 20 });
    expect(page.items.map((i) => i.canResend)).toEqual([true, true, false]);
  });
});

describe('NotificationsService.resend', () => {
  it('结构化载荷 → 原样入队 email + resendOf，projectId 取通知行', async () => {
    const payload = { kind: 'email' as const, address: 'a@b.c', title: 't', body: 'b', url: URL };
    const { service, add } = makeService(() => [{ id: 55, project_id: 7, title: 'x', body: 'y', resend_payload: payload }]);

    await service.resend(1, 55);

    expect(add).toHaveBeenCalledTimes(1);
    const [name, job] = add.mock.calls[0] as [string, Record<string, unknown>];
    expect(name).toBe('notify');
    expect(job).toMatchObject({
      projectId: 7,
      revisions: [],
      email: { address: 'a@b.c', title: 't', body: 'b', url: URL },
      resendOf: 55,
    });
  });

  it('旧通知无载荷 → 按正文解析后入队', async () => {
    const legacyRow = legacy();
    const { service, add } = makeService(() => [{ id: 56, project_id: 7, ...legacyRow, resend_payload: null }]);

    await service.resend(1, 56);

    const [, job] = add.mock.calls[0] as [string, { email: Record<string, unknown> }];
    expect(job.email).toEqual({
      address: 'a@b.c',
      title: '代码 Review 报告：项目「fgv100」r4156 通过',
      body: REPORT,
      url: URL,
    });
  });

  it('非本人/不存在 → 404', async () => {
    const { service } = makeService(() => []);
    await expect(service.resend(1, 99)).rejects.toThrow('通知不存在');
  });

  it('无载荷且旧正文不可解析 → 409', async () => {
    const { service } = makeService(() => [{ id: 57, project_id: 7, title: '普通通知', body: '正文', resend_payload: null }]);
    await expect(service.resend(1, 57)).rejects.toThrow('没有可重发的邮件载荷');
  });

  it('载荷结构损坏且旧正文不可解析 → 409', async () => {
    const { service } = makeService(() => [{ id: 58, project_id: 7, title: '普通通知', body: '正文', resend_payload: { kind: 'email', address: '' } }]);
    await expect(service.resend(1, 58)).rejects.toThrow('没有可重发的邮件载荷');
  });

  it('通知行 project_id 为 NULL → 409，不猜测项目', async () => {
    const payload = { kind: 'email' as const, address: 'a@b.c', title: 't', body: 'b' };
    const { service, add } = makeService(() => [{ id: 59, project_id: null, title: 'x', body: 'y', resend_payload: payload }]);
    await expect(service.resend(1, 59)).rejects.toThrow('通知关联的项目不存在');
    expect(add).not.toHaveBeenCalled();
  });
});
