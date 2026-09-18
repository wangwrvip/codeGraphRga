import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DingtalkChannel } from './dingtalk.channel';

function fakeFetch(body: unknown = { errcode: 0, errmsg: 'ok' }) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const fn = vi.fn(async (url: string, init?: { body?: string }) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, async json() { return body; }, async text() { return JSON.stringify(body); } };
  });
  return { fn, calls };
}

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

const HOOK = 'https://oapi.dingtalk.com/robot/send?access_token=abc123def456';
const MSG = { title: '标题', markdown: '## 正文', url: 'https://kb/review/1', level: 'info' as const };
/** markdown 正文 = 渠道正文 + 「查看详情」链接（拼接口径见 RenderedMessage.markdown/url） */
const MSG_TEXT = '## 正文\n\n[查看详情](https://kb/review/1)';

describe('钉钉渠道：webhook 投递与加签', () => {
  it('无 secret：URL 原样，body 为 msgtype=markdown + markdown.title/text', async () => {
    const { fn, calls } = fakeFetch();
    await new DingtalkChannel({ webhook: HOOK }, fn as never).send({ address: '13800000000' }, MSG);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(HOOK);
    expect(calls[0].body).toEqual({
      msgtype: 'markdown',
      markdown: { title: '标题', text: MSG_TEXT },
    });
  });

  it('有 secret：URL 追加 timestamp 与 sign，sign = base64(hmacSHA256(secret, `${timestamp}\\n${secret}`))', async () => {
    const secret = 'DING_SECRET_ABC';
    const timestamp = 1_760_000_000_000;
    const { fn, calls } = fakeFetch();
    const ch = new DingtalkChannel({ webhook: HOOK, secret }, { fetchImpl: fn as never, now: () => timestamp });
    await ch.send({ address: '13800000000' }, MSG);

    const expectedSign = createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
    expect(calls[0].url).toBe(`${HOOK}&timestamp=${timestamp}&sign=${encodeURIComponent(expectedSign)}`);
    expect(calls[0].url).toContain(`timestamp=${timestamp}`);
    expect(decodeURIComponent(calls[0].url.split('sign=')[1])).toBe(expectedSign);
  });

  it('url 已带 query 时用 & 追加；不带 query 时用 ? 追加（不产生双问号）', async () => {
    const { fn, calls } = fakeFetch();
    const ch = new DingtalkChannel({ webhook: 'https://oapi.dingtalk.com/robot/send', secret: 'S' }, { fetchImpl: fn as never, now: () => 1 });
    await ch.send({ address: 'a' }, MSG);
    expect(calls[0].url).toContain('/robot/send?timestamp=1&sign=');
  });

  it('errcode!==0 → 抛错，错误信息只带 errcode，不回显远端 errmsg，且不含 secret', async () => {
    const { fn } = fakeFetch({ errcode: 310000, errmsg: 'sign not match' });
    const err = await new DingtalkChannel({ webhook: HOOK, secret: 'DING_SECRET_ABC' }, fn as never)
      .send({ address: 'a' }, MSG).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('310000');
    expect((err as Error).message).not.toContain('sign not match');
    expect((err as Error).message).not.toContain('DING_SECRET_ABC');
  });

  it('远端 errmsg 回显 secret（及 base64 形式）→ 异常与任何级别的日志都不含它', async () => {
    const secret = 'DING_SECRET_ABC';
    const b64Secret = Buffer.from(secret, 'utf8').toString('base64');
    const logs = spyAllLogs();
    try {
      const { fn } = fakeFetch({ errcode: 310000, errmsg: `sign not match, AUTH ${b64Secret} secret=${secret}` });
      const err = await new DingtalkChannel({ webhook: HOOK, secret }, fn as never)
        .send({ address: 'a' }, MSG).catch((e: Error) => e);

      expect((err as Error).message).toContain('310000');
      expect((err as Error).message).not.toContain(b64Secret);
      expect((err as Error).message).not.toContain(secret);
      expect(logs.text()).not.toContain(b64Secret);
      expect(logs.text()).not.toContain(secret);
    } finally {
      logs.restore();
    }
  });

  it('verifyConfig：缺 webhook → 中文原因；仅有 webhook → null', () => {
    expect(new DingtalkChannel({ webhook: HOOK }, vi.fn() as never).verifyConfig()).toBeNull();
    expect(new DingtalkChannel({ webhook: '' }, vi.fn() as never).verifyConfig()).toBe('缺少 webhook');
  });
});
