import { timingSafeEqual } from 'node:crypto';

/**
 * 掩码阈值：短于该长度的 token 不保留首尾。
 * 「前 2 后 2」在 4 位 token 上会得到 `ab`+`cd`，等于把明文原样回显；
 * 只有在中间至少能藏住 4 位时才保留首尾（`su***en` 这种可辨识但不泄漏的形态）。
 */
const MASK_MIN_LENGTH = 8;

/**
 * 定时安全比较：长度不等直接 false（避免 timingSafeEqual 抛错），相等走 crypto.timingSafeEqual。
 * 只做「是否相等」的机械判断，不做「未配置」之类的语义判断——那是控制器侧 404 守卫的职责。
 */
export function safeTokenEqual(provided: string | undefined, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 项目 hook token 明文 → 掩码（前 2 后 2 保留；短 token 整体掩码）。绝不回显中间内容。 */
export function maskHookToken(token: string): string {
  if (token.length < MASK_MIN_LENGTH) return '*'.repeat(token.length);
  return `${token.slice(0, 2)}***${token.slice(-2)}`;
}
