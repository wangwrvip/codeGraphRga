import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ChannelsService } from './channels.service';

/**
 * 写时轻校验的**信号**（T8 修复轮 I-3）：
 * PUT 契约上不拦截不合法配置（校验发生在「测试发送」与 worker 装配时），但一个不合法配置
 * 落库后，list 视图对好配置与坏配置一律 configured:true, enabled:true——管理员分不清
 * 「配好了」与「配错了但存进去了」。故跳过校验时必须 warn 一条，且只带 kind（不带配置值/凭据）。
 */
const UPSERT_ROW = [{ kind: 'wecom', enabled: true, masked_hint: 'corpid=ww1***, agentid=' }];

function fakeDs() {
  return {
    query: vi.fn(async (sql: string) => (/FROM projects/.test(sql) ? [{ id: 1 }] : UPSERT_ROW)),
  };
}

/** 捕获 Logger.prototype.warn 的调用文本（Nest 实例 logger 走原型方法） */
function spyWarn() {
  const spy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  return {
    lines: () => spy.mock.calls.map((c) => String(c[0])),
    restore: () => spy.mockRestore(),
  };
}

/** 缺 agentid：normalize 后仍过不了 verifyConfig */
const BAD_WECOM = { corpid: 'ww1234567890', corpsecret: 'WECOM_CORPSECRET_PLAINTEXT_9527' };
const GOOD_WECOM = { ...BAD_WECOM, agentid: '100001' };
/** 本条 warn 的固定文案片段（用于把本信号与其它 warn 区分开） */
const MARKER = '未通过轻校验';

describe('ChannelsService.upsert：跳过轻校验时必须留信号', () => {
  it('配置缺必要字段 → 照常落库，但 warn 一条（只带 kind，不含任何配置值/凭据）', async () => {
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 3).toString('base64');
    const logs = spyWarn();
    try {
      const svc = new ChannelsService(fakeDs() as never);
      const view = await svc.upsert(1, 'wecom', BAD_WECOM, true);

      // 写时仍不拦截（对外行为不变）
      expect(view).toEqual({ kind: 'wecom', enabled: true, maskedHint: UPSERT_ROW[0].masked_hint, configured: true });

      const hits = logs.lines().filter((l) => l.includes(MARKER));
      expect(hits).toHaveLength(1);
      expect(hits[0]).toContain('kind=wecom');
      // 「只带 kind」：配置值与凭据一律不得出现在日志里
      expect(hits[0]).not.toContain('WECOM_CORPSECRET_PLAINTEXT_9527');
      expect(hits[0]).not.toContain('ww1234567890');
    } finally {
      logs.restore();
    }
  });

  it('配置通过轻校验 → 不留该信号（否则信号本身失真）', async () => {
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 3).toString('base64');
    const logs = spyWarn();
    try {
      const svc = new ChannelsService(fakeDs() as never);
      await svc.upsert(1, 'wecom', GOOD_WECOM, true);
      expect(logs.lines().filter((l) => l.includes(MARKER))).toHaveLength(0);
    } finally {
      logs.restore();
    }
  });
});
