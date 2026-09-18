import { afterEach, describe, expect, it, vi } from 'vitest';
import { WecomChannel, __resetWecomTokenCache } from './wecom.channel';

/** 记录两次 fetch 的 URL 与 body，并按序返回脚本化响应 */
function fakeFetch(responses: Array<{ ok?: boolean; body: unknown }>) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const fn = vi.fn(async (url: string, init?: { body?: string }) => {
    const next = responses[calls.length] ?? { body: {} };
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return {
      ok: next.ok ?? true,
      status: 200,
      async json() { return next.body; },
      async text() { return JSON.stringify(next.body); },
    };
  });
  return { fn, calls };
}

const CFG = { corpid: 'ww1234567890', corpsecret: 'SECRET_VALUE_XYZ', agentid: '100001' };
const MSG = { title: '标题', markdown: '## 正文', url: 'https://kb/review/1', level: 'alert' as const };

/** 收集 console 的 warn/error/debug 三个级别（「日志不含凭据」断言用） */
function spyAllLogs() {
  const spies = [
    vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    vi.spyOn(console, 'warn').mockImplementation(() => undefined),
    vi.spyOn(console, 'error').mockImplementation(() => undefined),
  ];
  return {
    text: () => spies.flatMap((s) => s.mock.calls).map((c) => c.map(String).join(' ')).join('\n'),
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}

describe('企微渠道：access_token 获取与消息发送', () => {
  afterEach(() => __resetWecomTokenCache());

  it('先取 token 再发消息：第二次 fetch 带 access_token，msgtype=markdown，agentid 与 touser 正确', async () => {
    const { fn, calls } = fakeFetch([
      { body: { errcode: 0, access_token: 'TOK-1', expires_in: 7200 } },
      { body: { errcode: 0, errmsg: 'ok' } },
    ]);
    await new WecomChannel(CFG, fn as never).send({ address: 'zhangsan' }, MSG);

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=ww1234567890&corpsecret=SECRET_VALUE_XYZ');
    expect(calls[1].url).toBe('https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=TOK-1');
    expect(calls[1].body).toMatchObject({
      touser: 'zhangsan',
      msgtype: 'markdown',
      agentid: '100001',
      markdown: { content: '## 正文' },
    });
  });

  it('access_token 进程内复用：连续两次 send 只取一次 token', async () => {
    const { fn, calls } = fakeFetch([
      { body: { errcode: 0, access_token: 'TOK-1', expires_in: 7200 } },
      { body: { errcode: 0, errmsg: 'ok' } },
      { body: { errcode: 0, errmsg: 'ok' } },
    ]);
    const ch = new WecomChannel(CFG, fn as never);
    await ch.send({ address: 'a' }, MSG);
    await ch.send({ address: 'b' }, MSG);

    expect(calls.filter((c) => c.url.includes('/gettoken'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes('/message/send'))).toHaveLength(2);
  });

  it('token 已过期时重新获取（expires_in 立即到期 → 第二次 send 再取一次）', async () => {
    const { fn, calls } = fakeFetch([
      { body: { errcode: 0, access_token: 'TOK-1', expires_in: 0 } },
      { body: { errcode: 0, errmsg: 'ok' } },
      { body: { errcode: 0, access_token: 'TOK-2', expires_in: 7200 } },
      { body: { errcode: 0, errmsg: 'ok' } },
    ]);
    const ch = new WecomChannel(CFG, fn as never);
    await ch.send({ address: 'a' }, MSG);
    await ch.send({ address: 'a' }, MSG);
    expect(calls.filter((c) => c.url.includes('/gettoken'))).toHaveLength(2);
    expect(calls[3].url).toContain('access_token=TOK-2');
  });

  it('errcode!==0 → 抛错，错误信息只带 errcode，不回显远端 errmsg（远端文本不可信），更不含 corpsecret', async () => {
    const { fn } = fakeFetch([
      { body: { errcode: 0, access_token: 'TOK-1', expires_in: 7200 } },
      { body: { errcode: 82001, errmsg: 'invalid party' } },
    ]);
    const err = await new WecomChannel(CFG, fn as never).send({ address: 'a' }, MSG).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('82001');
    // errmsg 是远端可控文本：一个回显凭据的企微/反代会把 corpsecret 送进 API 响应与日志
    expect((err as Error).message).not.toContain('invalid party');
    expect((err as Error).message).not.toContain('SECRET_VALUE_XYZ');
  });

  it('远端 errmsg 回显 corpsecret（及 base64 形式）→ 异常与任何级别的日志都不含它', async () => {
    const b64Secret = Buffer.from(CFG.corpsecret, 'utf8').toString('base64');
    const logs = spyAllLogs();
    try {
      const { fn } = fakeFetch([
        { body: { errcode: 0, access_token: 'TOK-1', expires_in: 7200 } },
        { body: { errcode: 40013, errmsg: `AUTH LOGIN ${b64Secret} secret=${CFG.corpsecret}` } },
      ]);
      const err = await new WecomChannel(CFG, fn as never).send({ address: 'a' }, MSG).catch((e: Error) => e);

      expect((err as Error).message).toContain('40013');
      expect((err as Error).message).not.toContain(b64Secret);
      expect((err as Error).message).not.toContain(CFG.corpsecret);
      expect(logs.text()).not.toContain(b64Secret);
      expect(logs.text()).not.toContain(CFG.corpsecret);
    } finally {
      logs.restore();
    }
  });

  it('取 token 本身失败（errcode!==0）→ 抛错且不泄露 corpsecret', async () => {
    const { fn } = fakeFetch([{ body: { errcode: 40013, errmsg: 'invalid corpid' } }]);
    const err = await new WecomChannel(CFG, fn as never).send({ address: 'a' }, MSG).catch((e: Error) => e);
    expect((err as Error).message).toContain('40013');
    expect((err as Error).message).not.toContain('invalid corpid');
    expect((err as Error).message).not.toContain('SECRET_VALUE_XYZ');
  });

  it('verifyConfig：缺 corpid / corpsecret / agentid → 返回对应中文原因', () => {
    const ch = new WecomChannel(CFG, vi.fn() as never);
    expect(ch.verifyConfig()).toBeNull();
    expect(new WecomChannel({ ...CFG, corpid: '' }, vi.fn() as never).verifyConfig()).toBe('缺少 corpid');
    expect(new WecomChannel({ ...CFG, corpsecret: undefined }, vi.fn() as never).verifyConfig()).toBe('缺少 corpsecret');
    expect(new WecomChannel({ ...CFG, agentid: '' }, vi.fn() as never).verifyConfig()).toBe('缺少 agentid');
  });
});
