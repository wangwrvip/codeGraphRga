/**
 * 评审分享 token（review-share-token）的前端状态。
 *
 * 来源只有邮件链接上的 `?token=...`：路由守卫读到后按 reviewId 记入内存 + sessionStorage，
 * axios 再按请求 URL 中的 `/reviews/<id>` 取对应 token。按评审分键存储，
 * 同一标签页先后打开多条分享链接时互不覆盖、互不串用。
 *
 * 本模块不 import 任何 Vue/Router 代码，便于在 node 环境的单测里直接验证。
 */

const KEY_PREFIX = 'kb.reviewShareToken.';
const memory = new Map<number, string>();

function keyOf(reviewId: number): string {
  return `${KEY_PREFIX}${reviewId}`;
}

/** sessionStorage 可能被隐私模式/策略禁用，任何访问异常都退化为内存态 */
function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** 记录一条评审的分享 token（路由守卫在放行分享链接时调用） */
export function rememberReviewShareToken(reviewId: number, token: string): void {
  if (!Number.isInteger(reviewId) || reviewId <= 0 || token === '') return;
  memory.set(reviewId, token);
  try {
    storage()?.setItem(keyOf(reviewId), token);
  } catch {
    // 存储失败不影响当前页面；内存态仍可用
  }
}

/** 取一条评审的分享 token；没有则 null */
export function reviewShareToken(reviewId: number): string | null {
  const cached = memory.get(reviewId);
  if (cached) return cached;
  try {
    const stored = storage()?.getItem(keyOf(reviewId)) ?? null;
    if (stored) memory.set(reviewId, stored);
    return stored;
  } catch {
    return null;
  }
}

/** `/reviews/<id>` 的路径（不含查询串）→ reviewId；不是评审详情路径则 null */
export function reviewIdFromPath(path: string): number | null {
  const m = /^\/reviews\/(\d+)\/?$/.exec(path);
  return m ? Number(m[1]) : null;
}

/** 任意请求 URL 里的评审 id（详情/评论/文件/diff 都命中；`/reviews` 列表不命中） */
export function reviewIdFromUrl(url: string | undefined): number | null {
  const m = /(?:^|\/)reviews\/(\d+)(?:\/|\?|$)/.exec(url ?? '');
  return m ? Number(m[1]) : null;
}

/** 请求应带哪条 token：按 URL 中的评审 id 精确匹配；其它接口一律不带 */
export function shareTokenForRequest(url: string | undefined): string | null {
  const reviewId = reviewIdFromUrl(url);
  return reviewId === null ? null : reviewShareToken(reviewId);
}

/** 当前路由是否处于分享只读模式（有 token 的评审详情页） */
export function isShareView(path: string): boolean {
  const reviewId = reviewIdFromPath(path);
  return reviewId !== null && reviewShareToken(reviewId) !== null;
}

/** 仅供测试：清空内存态，避免用例间串数据 */
export function __resetShareTokensForTest(): void {
  memory.clear();
}
