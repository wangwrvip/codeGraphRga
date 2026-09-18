import { describe, expect, it } from 'vitest';
import { EmailChannel } from './email.channel';
import type { SmtpSocket, SmtpTranscript } from './smtp';

/**
 * 脚本化 SMTP 会话替身：connect 返回 banner，之后按命令顺序返回应答，并记录「客户端发过什么」。
 * 每个元素可以是应答字符串数组（逐行），或 { silence: true } 表示服务器不应答（触发超时）。
 */
type Step = string | string[] | { silence: true };

function fakeSession(steps: Step[], banner: string[] = ['220 smtp.a.com ESMTP']) {
  const transcript: SmtpTranscript = { writes: [], connectCalls: [] };
  let i = 0;
  const make = (): SmtpSocket => ({
    async connect() { transcript.connectCalls.push(true); return { lines: banner }; },
    async write(line: string) {
      // 原样记录：实现发出的报文自带 CRLF 结尾（RFC 5321 要求 CRLF.CRLF 收尾），
      // 这里若剥掉会破坏 '\r\n.\r\n' 断言，故不做任何裁剪
      transcript.writes.push(line);
      const step = steps[i] ?? '250 ok';
      i += 1;
      // 不应答 = 返回一个永不 settle 的 Promise，模拟真实 socket 的静默（由实现侧超时兜底）
      if (typeof step === 'object' && 'silence' in step) return new Promise(() => undefined);
      return { lines: Array.isArray(step) ? step : [step] };
    },
    close() { /* noop */ },
  });
  return { transcript, factory: () => make() };
}

const CFG = {
  host: 'smtp.a.com', port: 465, secure: true,
  user: 'kb@a.com', pass: 'PASS_VALUE', from: 'kb@a.com',
};
const MSG = { title: '提交通知', markdown: '## 正文\n有改动', url: 'https://kb/review/1', level: 'info' as const };
/** 一次成功投递所需的应答序列（banner 由 connect 返回，不含在内） */
const OK_STEPS: Step[] = [['250-smtp.a.com', '250 AUTH LOGIN'], '334 VXNlcm5hbWU6', '334 UGFzc3dvcmQ6', '235 ok', '250 ok', '250 ok', '354 go', '250 queued', '221 bye'];

describe('邮件渠道：手写最小 SMTP 会话', () => {
  it('完整握手序列：EHLO → AUTH LOGIN → base64 用户名 → base64 密码 → MAIL FROM → RCPT TO → DATA → "." → QUIT', async () => {
    const { transcript, factory } = fakeSession(OK_STEPS);
    await new EmailChannel(CFG, { socketFactory: factory }).send({ address: 'to@b.com' }, MSG);

    const cmds = transcript.writes;
    expect(cmds[0]).toBe('EHLO kb.local');
    expect(cmds[1]).toBe('AUTH LOGIN');
    expect(cmds[2]).toBe(Buffer.from(CFG.user, 'utf8').toString('base64'));
    expect(cmds[3]).toBe(Buffer.from(CFG.pass, 'utf8').toString('base64'));
    expect(cmds[4]).toBe(`MAIL FROM:<${CFG.from}>`);
    expect(cmds[5]).toBe('RCPT TO:<to@b.com>');
    expect(cmds[6]).toBe('DATA');
    expect(cmds[cmds.length - 1]).toBe('QUIT');
    expect(transcript.connectCalls).toHaveLength(1);
  });

  it('中文主题按 RFC2047 base64 编码、正文 base64 编码，报文以 \\r\\n.\\r\\n 结束', async () => {
    const { transcript, factory } = fakeSession(OK_STEPS);
    await new EmailChannel(CFG, { socketFactory: factory }).send({ address: 'to@b.com' }, MSG);

    const data = transcript.writes[7];
    expect(data).toContain(`Subject: =?utf-8?B?${Buffer.from(MSG.title, 'utf8').toString('base64')}?=`);
    expect(data).toContain('Content-Type: text/plain; charset=utf-8');
    expect(data).toContain('Content-Transfer-Encoding: base64');
    const body = data.slice(data.indexOf('\r\n\r\n') + 4);
    expect(body.endsWith('\r\n.\r\n')).toBe(true);
    const decoded = Buffer.from(body.slice(0, -5).replace(/\r\n/g, ''), 'base64').toString('utf8');
    expect(decoded).toContain('## 正文');
    expect(decoded).toContain('https://kb/review/1');
  });

  it('服务器 5xx → 抛错，错误信息含响应码但不含密码与 base64 后的密码', async () => {
    const { factory } = fakeSession(['250 ok', '535 认证失败']);
    const err = await new EmailChannel(CFG, { socketFactory: factory }).send({ address: 'to@b.com' }, MSG).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('535');
    expect((err as Error).message).not.toContain('PASS_VALUE');
    expect((err as Error).message).not.toContain(Buffer.from(CFG.pass, 'utf8').toString('base64'));
  });

  it('超时（socket 不应答）→ 抛错且不挂起', async () => {
    const { factory } = fakeSession([{ silence: true }]);
    const startedAt = Date.now();
    const err = await new EmailChannel(CFG, { socketFactory: factory, timeoutMs: 120 })
      .send({ address: 'to@b.com' }, MSG).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('超时');
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });

  it('verifyConfig：缺 host/user/pass/from 各自返回中文原因；齐全 → null', () => {
    expect(new EmailChannel(CFG, {}).verifyConfig()).toBeNull();
    expect(new EmailChannel({ ...CFG, host: '' }, {}).verifyConfig()).toBe('缺少 host');
    expect(new EmailChannel({ ...CFG, user: '' }, {}).verifyConfig()).toBe('缺少 user');
    expect(new EmailChannel({ ...CFG, pass: undefined }, {}).verifyConfig()).toBe('缺少 pass');
    expect(new EmailChannel({ ...CFG, from: '' }, {}).verifyConfig()).toBe('缺少 from');
    expect(new EmailChannel({ ...CFG, port: 'abc' }, {}).verifyConfig()).toBe('port 必须是大于 0 的整数');
  });
});
