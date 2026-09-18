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
