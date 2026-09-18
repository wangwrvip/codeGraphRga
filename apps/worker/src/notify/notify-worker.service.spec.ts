import { describe, expect, it, vi } from 'vitest';
import { createCredentialCipher } from '@kb/shared';
import { NotifyWorkerService } from './notify-worker.service';

const KEY = Buffer.alloc(32, 3).toString('base64');
const cipher = createCredentialCipher(KEY);

/** 假 DataSource：只实现 query（本服务只读 notification_channels 一张表） */
function fakeDs(rows: unknown[]) {
  return { query: vi.fn(async () => rows) } as never;
}

function row(config: unknown, over: Record<string, unknown> = {}) {
  const t = cipher.encrypt(JSON.stringify(config));
  return {
    id: 1, project_id: 7, kind: 'dingtalk', config_enc: t.enc, config_iv: t.iv, config_tag: t.tag,
    masked_hint: '', enabled: true, ...over,
  };
}

describe('NotifyWorkerService：按项目装配可用渠道', () => {
  it('有合法行 → 装配出对应渠道', async () => {
    const svc = new NotifyWorkerService(fakeDs([row({ webhook: 'https://oapi.dingtalk.com/robot/send?access_token=x' })]), { cipher });
    const map = await svc.channelsFor(7);
    expect([...map.keys()]).toEqual(['dingtalk']);
  });

  it('cipher 为 null（未配主密钥）→ 空 Map（不抛错：通知降级站内信是正常路径）', async () => {
    const ds = fakeDs([row({ webhook: 'https://x/y?access_token=z' })]);
    const map = await new NotifyWorkerService(ds, { cipher: null }).channelsFor(7);
    expect(map.size).toBe(0);
    // 未配主密钥时不应去查库（密文无用，省一次往返）
    expect((ds as unknown as { query: ReturnType<typeof vi.fn> }).query).not.toHaveBeenCalled();
  });

  it('查询只取已启用的行，且按 project_id 过滤', async () => {
    const ds = fakeDs([]);
    await new NotifyWorkerService(ds, { cipher }).channelsFor(7);
    const [sql, params] = (ds as unknown as { query: ReturnType<typeof vi.fn> }).query.mock.calls[0];
    expect(sql).toContain('enabled = true');
    expect(sql).toContain('project_id=$1');
    expect(params).toEqual([7]);
  });

  it('密文被篡改 → 该渠道不可用，但仍不抛错', async () => {
    const broken = row({ webhook: 'https://x/y?access_token=z' });
    broken.config_enc = Buffer.from('tampered').toString('base64');
    const map = await new NotifyWorkerService(fakeDs([broken]), { cipher }).channelsFor(7);
    expect(map.size).toBe(0);
  });
});

/**
 * 脚本化 DataSource：认得出本服务的两条 SQL（项目行 / 审计 / 站内信广播），其余抛错——
 * 未脚本化的查询是测试失效，不是静默空数组。
 */
function scriptedDs(project: unknown[] = [{ id: 7, name: '监控平台' }]) {
  const audits: Array<Record<string, unknown>> = [];
  const broadcasts: Array<Record<string, unknown>> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (/FROM projects/i.test(sql)) return project;
    if (/INSERT INTO sync_events/i.test(sql)) {
      audits.push({ status: params[2], detail: JSON.parse(String(params[3])) as Record<string, unknown> });
      return [];
    }
    if (/INSERT INTO notifications/i.test(sql)) {
      const [projectId, title, body, link, level] = params as [number | null, string, string, string | null, string];
      broadcasts.push({ projectId, title, body, link, level });
      return [{ id: 1 }, { id: 2 }];
    }
    throw new Error(`未脚本化的 SQL（测试夹具需要补一条分支）：${sql}`);
  });
  return { ds: { query } as never, audits, broadcasts, query };
}

const job = (over: Record<string, unknown> = {}) =>
  ({
    id: 'notify:7:b-1',
    data: { projectId: 7, revisions: [101, 102], batchId: 'b-1' },
    opts: { attempts: 3 },
    attemptsMade: 3,
    ...over,
  }) as never;

describe('NotifyWorkerService.handleJobFailed：终态失败审计 + 告警（不受静默限制）', () => {
  it('重试未耗尽 → 既不写审计也不广播（把「还会重试」误报成终态会刷告警）', async () => {
    const { ds, audits, broadcasts } = scriptedDs();
    await new NotifyWorkerService(ds).handleJobFailed(job({ attemptsMade: 1 }), new Error('DB 抖动'));

    expect(audits).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });

  it('重试耗尽 → notify/error 审计（phase=final）+ 给全部 admin 的 level=alert 站内信', async () => {
    const { ds, audits, broadcasts } = scriptedDs();
    await new NotifyWorkerService(ds).handleJobFailed(job(), new Error('渠道整片不可用'));

    expect(audits).toEqual([{ status: 'error', detail: { phase: 'final', batchId: 'b-1', message: '渠道整片不可用' } }]);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ projectId: 7, link: '/projects/7', level: 'alert' });
    expect(String(broadcasts[0].title)).toContain('监控平台');
  });

  it('载荷没有项目维度 → 只留日志，不写库（sync_events 的外键与广播的收件对象都不存在）', async () => {
    const { ds, audits, broadcasts } = scriptedDs();
    await new NotifyWorkerService(ds).handleJobFailed(job({ data: { batchId: 'b-1' } }), new Error('坏载荷'));

    expect(audits).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });

  it('项目已删 → 跳过写入且不抛错（失败路径自身再失败不能打挂 worker）', async () => {
    const { ds, audits, broadcasts } = scriptedDs([]);
    await expect(new NotifyWorkerService(ds).handleJobFailed(job(), new Error('通知失败'))).resolves.toBeUndefined();

    expect(audits).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });

  it('job 为 undefined（BullMQ 未给 job 的边角）→ 空转不抛错', async () => {
    const { ds } = scriptedDs();
    await expect(new NotifyWorkerService(ds).handleJobFailed(undefined, new Error('x'))).resolves.toBeUndefined();
  });
});
