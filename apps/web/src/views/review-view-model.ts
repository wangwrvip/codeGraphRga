/**
 * 列表页与详情页的纯逻辑（**可测的部分从 SFC 里搬出来**）。
 *
 * 本仓的 `.vue` 组件不做单测（`build-script.spec.ts` 已写明：无组件测试基建，构建期的
 * `vue-tsc` 是组件类型唯一的自动化防线）。但「谁能在前端看到状态操作按钮」「哪些评论算
 * AI 意见」「列表 API 的查询串怎么拼」这三件事**必须**有测试——它们各自对应一次已经发生过的
 * 事故模式（组件交付但没人用的 ImpactPanel、两种降级语义混同、权限口径只靠服务端兜）。
 *
 * 所以把这三块做成纯函数放在这里，SFC 只做接线（模板 + 调用）。
 */

import type { CommitImpact, ReviewComment } from '../api';

/**
 * 状态操作按钮的**体验层**显隐：指派人 or admin。
 *
 * ⚠️ 这**不是鉴权**。服务端（`ReviewsService.transition`）对每一笔评审独立判定
 * 「非指派人且非 admin → 403」，那才是权威；这里隐藏按钮只是不给用户点出一个必然失败的按钮。
 * 前端**不得**为了「兜底」去放宽或收紧服务端的判定（例如把 admin 之外的角色也放出来）。
 *
 * `role` 为空串（尚未加载 / 未登录）按非 admin 处理：展示默认是保守的那一侧。
 */
export function canOperateReview(assigneeIds: readonly number[], myId: number | null, role: string): boolean {
  if (role === 'admin') return true;
  if (myId === null) return false;
  return assigneeIds.includes(myId);
}

/** 评论分组：AI 意见区在前（要显著标注），人工意见区在后 */
export function splitComments(comments: readonly ReviewComment[]): {
  ai: ReviewComment[];
  human: ReviewComment[];
} {
  return {
    ai: comments.filter((c) => c.source === 'ai'),
    human: comments.filter((c) => c.source !== 'ai'),
  };
}

/** 行级锚点面板要展示哪些「文件 + 行号」：只取人工评论里的行级锚点，AI 行级意见不在这里重复列 */
export function anchorTargets(comments: readonly ReviewComment[]): Array<{ path: string; line: number }> {
  const seen = new Set<string>();
  const out: Array<{ path: string; line: number }> = [];
  for (const c of comments) {
    if (c.source === 'ai' || c.path === null || c.line === null) continue;
    const key = `${c.path}#${c.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: c.path, line: c.line });
  }
  return out;
}

/** 某行锚点上的评论数 */
export function commentsAt(comments: readonly ReviewComment[], path: string, line: number): number {
  return comments.filter((c) => c.path === path && c.line === line).length;
}

/**
 * 「文件 + 行号」表单输入 → 锚点（N-6）。
 *
 * 为什么需要它：`anchorTargets()` 只从**已存在的人工行级评论**派生锚点，因此在本函数出现之前，
 * 行级评论面板在首次使用前恒为空、页面上**没有任何入口**能产生 `{path, line}` ——
 * tasks.md 4.3 的「文件 + 行号清单 + 锚点按钮」这条替代路径上根本没有可点的东西，
 * 只有裸 REST 能写进行级评论。
 *
 * 返回 `null` = 表单还没填完（按钮据此置灰），**不**在缺文件/行号时补一个默认值：
 * 服务端只按「path 与 line 是否给齐」区分行级评论与整体评论（`path`/`line` 均为 NULL），
 * 半截锚点会变成一条谁都点不开的评论。行号必须是**正整数**（`#L0` 不是合法行号）。
 *
 * 入参按「原始表单值」声明而不是先转好：`el-input-number` 未填时给 `null`、清空后可能回空串。
 */
export function parseAnchorInput(input: {
  path: string | null | undefined;
  line: string | number | null | undefined;
}): { path: string; line: number } | null {
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  if (!path) return null;

  const raw = typeof input.line === 'string' ? input.line.trim() : input.line;
  if (raw === null || raw === undefined || raw === ('' as unknown)) return null;
  const line = Number(raw);
  if (!Number.isInteger(line) || line < 1) return null;

  return { path, line };
}

/**
 * 列表查询串。
 *
 * `mine` 只在**为真**时才发（不发 `mine=false`）：服务端的过滤条件是 `mine=true`，
 * 发一个假的布尔值只是噪音，也让「关掉开关」与「不带该参数」在日志里无法区分。
 * 空字符串同理不发（`status=''` 会被服务端当成一个真实的状态值）。
 */
/** `fetchReviews` 的**查询参数**形状（与 `api.ts` 的签名同形，避免调用点再断言一次）。
 *  注意别与上面的 `ReviewsQuery`（那是**响应**的列表形状）混——两者名字都含 Query，
 *  这里是列表接口的入参、后者是出参。 */
export interface ReviewsListQuery {
  projectId?: number;
  status?: string;
  mine?: boolean;
  page: number;
  pageSize: number;
}

export function buildReviewsQuery(input: {
  projectId?: number | null;
  status?: string | null;
  mine: boolean;
  page: number;
  pageSize: number;
}): ReviewsListQuery {
  // page/pageSize 必发；其余按真值判断——空串会被服务端当成一个真实的状态值（`status=''` 查不到任何东西）
  const q: ReviewsListQuery = { page: input.page, pageSize: input.pageSize };
  if (input.projectId) q.projectId = input.projectId;
  if (input.status) q.status = input.status;
  if (input.mine) q.mine = true;
  return q;
}

/** 列表行的状态中文名（未知状态原样显示，不装作认识） */
export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

const STATUS_LABELS: Record<string, string> = {
  pending: '待评审',
  reviewing: '评审中',
  approved: '已通过',
  rejected: '已驳回',
};

/**
 * 详情页「影响面」段落的分支裁决。
 *
 * 两种降级语义**不同构**，这里就是它们的分离点：
 *
 * - `loading`：请求还没回来；
 * - `unavailable`：影响面接口**恒 200**，`impact` 为 null 就是「尚未计算」（后端在
 *   `/projects/:id/commits/:rev/impact` 上把 NULL 合成为 `level:'unavailable'` + `reason:'尚未计算'`）。
 *   **不是错误**，不显示红色报错。
 * - `ready`：拿到了影响面数据。
 *
 * diff 的降级走的是**另一条路**（svn 不可达 → 503 → `diffError` 展示），
 * 绝不会因为影响面是 200 就被掩盖：两条错误各自一个 ref、各自一个提示位。
 */
export function impactSectionState(input: { loading: boolean; impact: CommitImpact | null }): 'loading' | 'unavailable' | 'ready' {
  if (input.loading) return 'loading';
  return input.impact ? 'ready' : 'unavailable';
}

/**
 * 详情页 diff 段落的分支裁决。
 *
 * 与影响面**并列且独立**：503 走 `error`，不会退化成「空白页面」或「影响面可用所以整页正常」。
 */
export function diffSectionState(input: {
  loading: boolean;
  error: string;
  files: readonly unknown[] | null;
}): 'loading' | 'error' | 'empty' | 'ready' {
  if (input.loading) return 'loading';
  if (input.error) return 'error';
  return input.files && input.files.length > 0 ? 'ready' : 'empty';
}

/** 列表分页：总数与页大小算出页数（至少 1 页，避免空列表出现 0 页的翻页器） */
export function pageCount(total: number, pageSize: number): number {
  if (pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}
