import { describe, expect, it } from 'vitest';
import {
  REMOTE_TEXT_MAX,
  redactSecrets,
  safeRemoteCode,
  sanitizeRemoteText,
} from './errors';

/**
 * 远端文本的消毒与抹除（T8 修复轮 I-5 的「同一过滤」）：
 * 远端文本只在 debug 日志出现，且必须先过这两个函数——长度上限、控制字符剥离、已知凭据抹除。
 * 控制字符用 fromCharCode 构造，避免源码里出现真实的不可见字节。
 */
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);
const TAB = String.fromCharCode(9);
const NUL = String.fromCharCode(0);
const DEL = String.fromCharCode(127);

describe('sanitizeRemoteText：远端文本进日志前的消毒', () => {
  it('剥离 CR/LF/TAB/NUL/DEL 等控制字符（否则可伪造日志行）', () => {
    const raw = `250 ok${CR}${LF}535 假行${TAB}尾${NUL}${DEL}`;
    const safe = sanitizeRemoteText(raw);
    expect(safe).toBe('250 ok 535 假行 尾');
    for (const ch of [CR, LF, TAB, NUL, DEL]) expect(safe).not.toContain(ch);
  });

  it('压缩连续空白并去掉首尾空白', () => {
    expect(sanitizeRemoteText(`  ${CR}${LF}a   b  `)).toBe('a b');
  });

  it(`截断到 ${REMOTE_TEXT_MAX} 字符（长应答不得灌满日志）`, () => {
    const safe = sanitizeRemoteText('x'.repeat(1000));
    expect(safe).toHaveLength(REMOTE_TEXT_MAX);
    expect(sanitizeRemoteText('y'.repeat(10), 4)).toBe('yyyy');
  });

  it('非字符串输入降级为空串而不是抛错', () => {
    expect(sanitizeRemoteText(undefined)).toBe('');
    expect(sanitizeRemoteText(null)).toBe('');
    expect(sanitizeRemoteText(42)).toBe('42');
  });
});

describe('redactSecrets：已知凭据的两种形态都抹掉', () => {
  it('原文与 base64 形式都替换为 ***', () => {
    const secret = 'SECRET_VALUE_XYZ';
    const b64 = Buffer.from(secret, 'utf8').toString('base64');
    const out = redactSecrets(`AUTH LOGIN ${b64} secret=${secret}`, [secret]);
    expect(out).not.toContain(secret);
    expect(out).not.toContain(b64);
    expect(out).toContain('***');
  });

  it('空凭据不参与替换（否则会污染整段文本）', () => {
    expect(redactSecrets('abc', ['', undefined as unknown as string])).toBe('abc');
  });
});

describe('safeRemoteCode：errcode 同样来自远端，只接受数字', () => {
  it('数字与纯数字字符串原样渲染', () => {
    expect(safeRemoteCode(40013)).toBe('40013');
    expect(safeRemoteCode('40013')).toBe('40013');
  });

  it('其余一律渲染成「未知」（远端塞进来的任意文本不得进错误消息）', () => {
    expect(safeRemoteCode('AUTH LOGIN U0VDUkVU')).toBe('未知');
    expect(safeRemoteCode(undefined)).toBe('未知');
    expect(safeRemoteCode('')).toBe('未知');
    expect(safeRemoteCode({})).toBe('未知');
  });
});
