/**
 * 列表页与详情页的纯逻辑（**可测的部分从 SFC 里搬出来**）。
 *
 * 本仓的 `.vue` 组件不做单测（`build-script.spec.ts` 已写明：无组件测试基建，构建期的
 * `vue-tsc` 是组件类型唯一的自动化防线）。但「谁能在前端看到状态操作按钮」「哪些评论算
 * AI 意见」「列表 API 的查询串怎么拼」这三件事**必须**有测试——它们各自对应一次已经发生过的
 * 事故模式（组件交付但没人用的 ImpactPanel、两种降级语义混同、权限口径只靠服务端兜）。
 *
 * 所以把这三块做成纯函数放在这里，SFC 只做接线（模板 + 调用）。
 * 后来追加的段落沿用同一条纪律：评审变更文件面板（清单过滤/徽标/统计条/单文件状态机，
 * 见文件末尾一节）也是先把可测逻辑搬出来再接线。
 */

import { parseAiCommentBody, type AiBatchSummary, type FindingSeverity } from '@kb/shared';
import type { CommitImpact, DiffFileDto, ReviewComment, ReviewFileDiffDto, ReviewFileItem } from '../api';

/**
 * 表态按钮的**体验层**显隐：我在不在指派名单（multi-reviewer-consensus 起无角色参数）。
 *
 * ⚠️ 这**不是鉴权**。服务端（`ReviewsService.transition`）对每一笔评审独立判定
 * 「非指派 → 403」，admin 也不例外；这里隐藏按钮只是不给用户点出一个必然失败的按钮。
 * 前端**不得**为了「兜底」去放宽或收紧服务端的判定。
 *
 * `myId` 为 null（尚未加载 / 未登录）按不在名单处理：展示默认是保守的那一侧。
 */
export function canVoteReview(assigneeIds: readonly number[], myId: number | null): boolean {
  if (myId === null) return false;
  return assigneeIds.includes(myId);
}

/** 评审进度区的一行：一个指派人的表态结论（未表态 verdict='none'） */
export interface VerdictRow { userId: number; username: string; verdict: 'approved' | 'rejected' | 'none' }

/**
 * 逐人表态进度：表态行（review_verdicts）merge 指派名单，名单序即行序（api 侧按用户 id 升序）。
 * 用户名的 fallback 链：表态行自带的 username（用户已删号时为 null）→ 名单 JOIN 的 username → `#id`。
 * `approved` 只数「已通过」票；total 是名单人数，与已表态人数是两回事。
 */
export function verdictProgress(input: {
  assigneeIds: readonly number[];
  assignees: ReadonlyArray<{ id: number; username: string }>;
  verdicts: ReadonlyArray<{ userId: number; username: string | null; verdict: 'approved' | 'rejected' }>;
}): { total: number; approved: number; rows: VerdictRow[] } {
  const nameOf = new Map(input.assignees.map((a) => [a.id, a.username]));
  const byUser = new Map(input.verdicts.map((v) => [v.userId, v]));
  const rows: VerdictRow[] = input.assigneeIds.map((id) => {
    const v = byUser.get(id);
    return { userId: id, username: v?.username ?? nameOf.get(id) ?? `#${id}`, verdict: v?.verdict ?? 'none' };
  });
  return { total: rows.length, approved: rows.filter((r) => r.verdict === 'approved').length, rows };
}

/**
 * 表态按钮的可投性与不可投原因（顺序即服务端拒绝的优先级）：
 * 终态（评审已定稿）→ 非指派（服务端必 403）→ 已表态（服务端必 409）→ 可投。
 * `reason` 非空即不可投，模板直接展示这句话，不做本地二次文案。
 */
export function voteAvailability(input: {
  status: string; isAssignee: boolean; myVerdict: 'approved' | 'rejected' | null;
}): { canVote: boolean; reason: string } {
  if (input.status === 'approved' || input.status === 'rejected') return { canVote: false, reason: '评审已定稿' };
  if (!input.isAssignee) return { canVote: false, reason: '你不是这笔评审的评审人' };
  if (input.myVerdict !== null) return { canVote: false, reason: '已表态过' };
  return { canVote: true, reason: '' };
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

/** 评论锚点的稳定键：`path#line`（path/line 都非空才成立） */
export function anchorKey(path: string, line: number): string {
  return `${path}#${line}`;
}

/**
 * 按锚点分组评论（保持输入顺序，即 id 升序）。整体评论（无 path/line）不进入分组。
 * diff 行内渲染用它做 O(1) 查找，避免每行线性扫描整份评论。
 */
export function commentsByAnchor(comments: readonly ReviewComment[]): Map<string, ReviewComment[]> {
  const map = new Map<string, ReviewComment[]>();
  for (const c of comments) {
    if (c.path === null || c.line === null) continue;
    const key = anchorKey(c.path, c.line);
    const list = map.get(key);
    if (list) list.push(c);
    else map.set(key, [c]);
  }
  return map;
}

// ---------------------------------------------------------------------------
// AI 意见的等级过滤 / 采纳 / 忽略，以及人工评论的编辑权限（review-detail-ux）
// ---------------------------------------------------------------------------

/** 过滤下拉的取值：`all` 或三个等级之一（等级语义是「>=」，见 visibleAiComments） */
export type AiSeverityFilter = 'all' | FindingSeverity;

/** 等级优先级：error > warn > info。过滤选 `warn` 时 error + warn 都显示。 */
const SEVERITY_RANK: Record<FindingSeverity, number> = { info: 1, warn: 2, error: 3 };

/**
 * 一条 AI 意见的等级。等级没有单独的列，沿用落库口径的正文前缀 `[error]/[warn]/[info]`
 * （`composeBody`），解析用 `@kb/shared` 的 `parseAiCommentBody`——与评审报告邮件同源，
 * 不在这里另写一份正则。前缀缺失（历史数据/上游漂移）按 `info` 兜底。
 */
export function aiCommentSeverity(comment: ReviewComment): FindingSeverity {
  return comment.source === 'ai' ? parseAiCommentBody(comment.body).severity : 'info';
}

/**
 * AI 意见区实际显示的条目：排除已忽略（仅本页内存态），再按「>= 所选等级」过滤。
 * 人工评论不进入这个集合——过滤只作用于 AI 意见区。
 */
export function visibleAiComments(
  comments: readonly ReviewComment[],
  opts: { filter: AiSeverityFilter; ignored: ReadonlySet<number> },
): ReviewComment[] {
  return comments.filter((c) => {
    if (c.source !== 'ai' || opts.ignored.has(c.id)) return false;
    if (opts.filter === 'all') return true;
    return SEVERITY_RANK[aiCommentSeverity(c)] >= SEVERITY_RANK[opts.filter];
  });
}

/** 评论正文上限（与服务端 `MAX_BODY` 同口径；采纳时超长截断而不是提交必失败） */
export const MAX_COMMENT_BODY = 4000;

/** 「采纳」评论的来源前缀（引擎名缺失时用「未知引擎」，与显示口径一致） */
export function adoptedCommentPrefix(engine: string | null): string {
  const name = engine?.trim() || '未知引擎';
  return `采纳自 AI（${name}）：`;
}

/** 把 AI 原文逐行转成 `> ` 引用行；空行保留 `> `，避免在正文里形成与采纳评论分隔的空行 */
function quoteAiBodyLines(body: string): string[] {
  return body.split('\n').map((line) => `> ${line}`);
}

/**
 * 按「来源前缀 + 空行 + AI 原文引用块 + 空行后的采纳评论」拼人工评论正文，并保证不超过 4000 字符。
 * 带评论时优先保住用户评论，只裁剪 AI 原文引用（保留省略号）。
 */
export function buildAdoptedCommentBody(prefix: string, body: string, comment = ''): string {
  const head = `${prefix}\n\n`;
  const note = comment.trim();
  const tail = note ? `\n\n${note}` : '';
  const fullQuote = quoteAiBodyLines(body).join('\n');
  const budget = MAX_COMMENT_BODY - head.length - tail.length;
  if (budget <= 0) {
    const text = `${head}${fullQuote}${tail}`;
    return text.length <= MAX_COMMENT_BODY ? text : `${text.slice(0, MAX_COMMENT_BODY - 1)}…`;
  }
  let quote = fullQuote;
  if (quote.length > budget) {
    const sliced = fullQuote.slice(0, Math.max(0, budget - 1)).replace(/\n+$/, '');
    quote = sliced ? `${sliced}…` : '> …';
    if (quote.length > budget) quote = quote.slice(0, budget);
  }
  return `${head}${quote}${tail}`;
}

/**
 * 「采纳」生成的人工评论正文：`采纳自 AI（引擎名）：` + 引用格式的 AI 原文 + 可选采纳评论。
 * 引用格式（`> ` 行 + 空行分隔）让评审建议区能可靠拆分 AI 原文与人工评论，并把 AI 引用做成只读框。
 */
export function adoptedCommentBody(engine: string | null, body: string, comment = ''): string {
  return buildAdoptedCommentBody(adoptedCommentPrefix(engine), body, comment);
}

/** 解析后的采纳评论结构：展示与编辑时用 prefix/aiBody/comment 分离渲染与回写 */
export interface ParsedAdoptedComment {
  /** 首行来源前缀（`采纳自 AI（引擎）：`） */
  prefix: string;
  /** AI 原文（已去掉引用标记） */
  aiBody: string;
  /** 采纳评论（可为空） */
  comment: string;
}

/**
 * 解析「采纳自 AI」人工评论正文：
 * - 新格式：prefix 后空行 + 连续 `> ` 引用行，再空行后为采纳评论；
 * - 旧格式（0.1.5 及以前）：prefix 后直接是 AI 原文，无引用标记；传入当前评审的已知 AI 原文列表
 *   才能精确切出采纳评论。找不到匹配时整段按 AI 原文兜底、评论为空，绝不把旧格式当普通评论。
 * 普通人工评论返回 null。
 */
export function parseAdoptedCommentBody(
  body: string,
  knownAiBodies: readonly string[] = [],
): ParsedAdoptedComment | null {
  const nl = body.indexOf('\n');
  if (nl <= 0) return null;
  const prefix = body.slice(0, nl);
  if (!/^采纳自 AI（.+）：$/.test(prefix)) return null;
  const rest = body.slice(nl + 1);
  const lines = rest.split('\n');
  // 新格式：prefix 后紧跟一个空行，再以 > 引用行块开头
  if (lines.length >= 2 && lines[0] === '' && lines[1].startsWith('>')) {
    const quote: string[] = [];
    let i = 1;
    while (i < lines.length && lines[i].startsWith('>')) {
      const line = lines[i];
      quote.push(line === '>' ? '' : line.startsWith('> ') ? line.slice(2) : line.slice(1));
      i += 1;
    }
    while (i < lines.length && lines[i] === '') i += 1;
    return { prefix, aiBody: quote.join('\n'), comment: lines.slice(i).join('\n').trim() };
  }
  // 兼容旧格式：按已知 AI 原文长度从长到短精确匹配
  const candidates = [...knownAiBodies].filter((b) => b.length > 0).sort((a, b) => b.length - a.length);
  for (const ai of candidates) {
    if (rest === ai) return { prefix, aiBody: ai, comment: '' };
    if (rest.startsWith(`${ai}\n\n`)) {
      return { prefix, aiBody: ai, comment: rest.slice(ai.length + 2).trim() };
    }
  }
  return { prefix, aiBody: rest, comment: '' };
}

/**
 * 该 AI 意见是否已被当前用户采纳：同锚点 + 当前用户写过以「采纳自 AI（引擎）：」开头的人工评论。
 *
 * 不落额外的「已采纳」表：AI 重跑会删除并重插评论（id 全变），按 id 记录必然失效。
 * 按前缀而非完整正文判定（OPT-02）：采纳编辑框允许用户在预填正文上补充/修改自己的意见，
 * 只要保留了来源前缀就仍算已采纳；刷新后仍成立，也不会因为编辑而让「采纳」按钮复活。
 */
export function isAiCommentAdopted(
  ai: ReviewComment,
  human: readonly ReviewComment[],
  myId: number | null,
): boolean {
  if (myId === null) return false;
  const prefix = adoptedCommentPrefix(ai.engine);
  return human.some((c) =>
    c.authorId === myId && c.path === ai.path && c.line === ai.line && c.body.startsWith(prefix));
}

/** AI 意见严重度摘要（供折叠摘要条展示；忽略项由调用方传入前先排除） */
export interface AiSeveritySummary {
  total: number;
  error: number;
  warn: number;
  info: number;
}

/**
 * 统计一组评论里的 AI 意见条数与各等级数量（非 AI 评论不计入）。
 * 等级解析复用 `aiCommentSeverity`（与过滤器同一来源，不另写正则）。
 */
export function aiSeveritySummary(comments: readonly ReviewComment[]): AiSeveritySummary {
  const out: AiSeveritySummary = { total: 0, error: 0, warn: 0, info: 0 };
  for (const c of comments) {
    if (c.source !== 'ai') continue;
    out.total += 1;
    out[aiCommentSeverity(c)] += 1;
  }
  return out;
}

/**
 * 编辑 / 删除按钮的体验层显隐：仅作者本人、且评审未终态。服务端对同一规则再做一次判定
 * （403 / 409），这里只是不给用户一个必然失败的按钮。
 */
export function canEditComment(comment: ReviewComment, reviewStatus: string, myId: number | null): boolean {
  if (myId === null || comment.source !== 'human' || comment.authorId !== myId) return false;
  return reviewStatus !== 'approved' && reviewStatus !== 'rejected';
}

/**
 * 「文件 + 行号」表单输入 → 锚点（手动写行级评论）。
 *
 * 行级评论的主入口是 diff 行尾「＋」；本函数只服务于保留的手输表单——二进制文件、
 * 无 diff 内容或存量评审没有可点的行内入口，需要手输定位。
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

/** `fetchReviews` 的**查询参数**形状（与 `api.ts` 的签名同形，避免调用点再断言一次） */
export interface ReviewsListQuery {
  projectId?: number;
  status?: string;
  mine?: boolean;
  page: number;
  pageSize: number;
}

/**
 * 列表查询串。
 *
 * `mine` 只在**为真**时才发（不发 `mine=false`）：服务端的过滤条件是 `mine=true`，
 * 发一个假的布尔值只是噪音，也让「关掉开关」与「不带该参数」在日志里无法区分。
 * 空字符串同理不发（`status=''` 会被服务端当成一个真实的状态值）。
 */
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
 * 列表分页：总数与页大小算出页数（至少 1 页，避免空列表出现 0 页的翻页器）
 */
export function pageCount(total: number, pageSize: number): number {
  if (pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

// ---------------------------------------------------------------------------
// 评审变更文件面板（文件清单 + 按需单文件 diff）：清单/徽标/状态机的纯逻辑
// ---------------------------------------------------------------------------

/**
 * 文件树节点（GitHub 提交页 File tree 同款）：目录 / 文件的判别联合。
 *
 * `path` 是**从仓库根到该节点**的完整路径（目录无尾斜杠，如 `libStore/app`），树按它寻址
 * （展开集合的键、行的 key 都用它）；`file` 只在文件节点上，携带行渲染所需的全部元数据。
 */
export type FileTreeNode =
  | { kind: 'dir'; name: string; path: string; children: FileTreeNode[] }
  | { kind: 'file'; name: string; path: string; file: ReviewFileItem };

/**
 * 平铺渲染行（v-for 一维数组渲染递归结构，避免递归组件）：目录行带 `expanded` 供模板画
 * ▸/▾，文件行带 `file` 供 +N/−N、徽标与点击取数；`depth` 决定缩进。收起子树**不产生行**。
 */
export type FileTreeRow =
  | { kind: 'dir'; name: string; path: string; depth: number; expanded: boolean }
  | { kind: 'file'; name: string; path: string; depth: number; file: ReviewFileItem };

/**
 * 按路径段把清单建成嵌套树。排序同 GitHub 文件树：**同层目录在前、文件在后，各自按名
 * 升序**（码点序，测试可复现）。输入应是**过滤后**的清单——这样无命中文件的目录根本不
 * 出现（GitHub 稀疏树），命中文件的祖先目录自动补全。
 */
export function buildFileTree(files: readonly ReviewFileItem[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];
  // 目录节点按完整路径索引：既要「同一目录的文件归到一个节点」，也要让不同父目录下的
  // 同名目录（app/lib 与 web/lib）互不干扰。虚拟根 '' 不进返回值，只当收纳容器。
  const dirs = new Map<string, Extract<FileTreeNode, { kind: 'dir' }>>([['', { kind: 'dir', name: '', path: '', children: root }]]);

  for (const f of files) {
    const segs = f.path.split('/').filter((s) => s !== '');
    let parent = dirs.get('')!;
    for (let i = 0; i < segs.length - 1; i++) {
      const path = parent.path ? `${parent.path}/${segs[i]}` : segs[i];
      let d = dirs.get(path);
      if (!d) {
        d = { kind: 'dir', name: segs[i], path, children: [] };
        dirs.set(path, d);
        parent.children.push(d);
      }
      parent = d;
    }
    parent.children.push({ kind: 'file', name: segs[segs.length - 1] ?? f.path, path: f.path, file: f });
  }

  const sortNodes = (nodes: FileTreeNode[]): void => {
    nodes.sort((a, b) =>
      a.kind === b.kind ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.kind === 'dir' ? -1 : 1);
    for (const n of nodes) if (n.kind === 'dir') sortNodes(n.children);
  };
  sortNodes(root);
  return root;
}

/**
 * 树 → 可见行序列（深度优先）：目录行是否展开由 `expanded` 集合判定，收起的子树整枝跳过。
 * 平铺产出一维数组，模板一个 v-for 渲染完，不需要递归组件。
 */
export function flattenFileTree(nodes: readonly FileTreeNode[], expanded: ReadonlySet<string>): FileTreeRow[] {
  const out: FileTreeRow[] = [];
  const walk = (list: readonly FileTreeNode[], depth: number): void => {
    for (const n of list) {
      if (n.kind === 'dir') {
        const isOpen = expanded.has(n.path);
        out.push({ kind: 'dir', name: n.name, path: n.path, depth, expanded: isOpen });
        if (isOpen) walk(n.children, depth + 1);
      } else {
        out.push({ kind: 'file', name: n.name, path: n.path, depth, file: n.file });
      }
    }
  };
  walk(nodes, 0);
  return out;
}

/**
 * 树里全部目录路径（深度优先序）。两个用途：清单加载后**默认全展开**（与旧平铺清单等价，
 * 2059 文件已验证可渲染）；过滤态**强制全展开**——命中文件的祖先必须可见，否则过滤结果
 * 会「藏」在收起的目录里（GitHub 过滤时同款行为）。
 */
export function collectDirPaths(nodes: readonly FileTreeNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.kind !== 'dir') continue;
    out.push(n.path);
    collectDirPaths(n.children, out);
  }
  return out;
}

/**
 * 子串过滤（大小写不敏感）。过滤是「帮我找到那个文件」而不是语法判定，按目录名收敛
 * （`libStore`）是最常用路径，大小写差异不该挡人。空白查询回全量、顺序保持清单序。
 */
export function filterFiles(files: readonly ReviewFileItem[], query: string): ReviewFileItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...files];
  return files.filter((f) => f.path.toLowerCase().includes(q));
}

/**
 * 行尾状态徽标（正常行一个都没有）：四个徽标都是「这份差异**不完整/不存在**」的提示，
 * 对评审人必须可见——它们解释了为什么点开有的文件没有 diff 可看。
 */
export function fileRowBadges(f: ReviewFileItem): string[] {
  const out: string[] = [];
  if (f.isBinary) out.push('二进制');
  if (f.isTruncated) out.push('超限截断');
  if (f.skipped) out.push('差异未存');
  if (!f.stored) out.push('无文本差异');
  return out;
}

/** 顶部统计条（GitHub commit 页同款）：文件数 + 全量 ±N（stored=false 行计数为 0，不影响总和） */
export function filesSummary(files: readonly ReviewFileItem[]): { count: number; additions: number; deletions: number } {
  return {
    count: files.length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
  };
}

/**
 * 单文件 diff 区的状态机：idle → loading → ready | noContent | error。
 *
 * `noContent` 的三种**列表已知**来源（stored=false / isBinary / skipped）优先于 `file` 判定——
 * 面板对它们根本不发请求（stored=false 必然 404，isBinary/skipped 的 hunks 就是空数组），
 * 状态机必须在不依赖响应的情况下给出同一答案。`isTruncated` **不在其列**：尾部 hunk 被丢
 * 但已存部分照样可评审 → ready，由面板加「尾部未存储」提示（DiffViewer 内另有 2000 行显示截断）。
 */
export function fileDiffState(input: {
  selected: ReviewFileItem | null;
  loading: boolean;
  error: string;
  file: ReviewFileDiffDto | null;
}): 'idle' | 'loading' | 'error' | 'noContent' | 'ready' {
  const { selected, loading, error, file } = input;
  if (!selected) return 'idle';
  if (loading) return 'loading';
  if (error) return 'error';
  if (!selected.stored || selected.isBinary || selected.skipped) return 'noContent';
  if (!file) return 'loading'; // 理论不可达（请求回来必设 file 或 error），兜底到加载态
  if (file.hunks.length === 0) return 'noContent'; // 只有拉回来才知道的空差异（如空文件改动）
  return 'ready';
}

/** noContent 的原因文案：几种来源在页面上必须是不同的话，不能都叫「无差异」 */
export function noContentReason(selected: ReviewFileItem | null, file: ReviewFileDiffDto | null): string {
  if (selected && !selected.stored) return '该文件在此评审中没有文本差异（可能是纯属性变更，diff 无 Index 段）';
  if (selected?.isBinary || file?.isBinary) return '二进制文件，无文本差异';
  if (selected?.skipped || file?.skipped) return '该评审差异总量超预算，此文件只存了计数、未存差异内容';
  return '该文件没有可显示的差异内容';
}

/**
 * 单文件请求失败文案。503 沿用旧整页 diff 的「SVN 不可达」口径：只有库存 miss 的回退路径
 * 才会碰 svn（api 容器对该源库必败 E230001），404 是「此文件无文本差异」不是「出错了」。
 */
export function fileDiffErrorText(status?: number): string {
  if (status === 503) return '差异暂不可用：SVN 不可达（503），可稍后重试';
  if (status === 404) return '该文件在此评审中无文本差异';
  return '差异加载失败';
}

// ---------------------------------------------------------------------------
// 历史页 diff 详情（提交修订 / 区间对比的「左文件树 + 右对比」页）
// ---------------------------------------------------------------------------

/**
 * 历史 diff 接口的 `DiffFileDto[]` → 文件树清单行形态：历史 diff 是 worker 整段落库的
 * 纯文本差异（无二进制/截断/跳过语义），四个落库状态位按全「正常」补齐，即可原样复用
 * 评审面板那套树纯函数（buildFileTree/filterFiles/filesSummary/fileRowBadges）。
 * hunks 保留在行对象里（点击文件行直接从内存取，历史页没有按文件寻址的二级接口）。
 */
export function diffFilesToItems(files: readonly DiffFileDto[]): ReviewFileItem[] {
  return files.map((f) => ({ ...f, isBinary: false, isTruncated: false, skipped: false, stored: true }));
}

/** 分批评审提示条文案（design §7）：`ai_batch` 为空（小提交/存量行）返回 null 不渲染。
 *  三分支：全成功 / partial（M/N 批成功）；uncovered 与 oversized 各自追加一句。 */
export function aiBatchNotice(batch: AiBatchSummary | null): string | null {
  if (!batch) return null;
  const n = batch.batches;
  let text: string;
  if (batch.failed.length === 0) {
    text = `本提交改动较大，AI 分 ${n} 批评审`;
    if (batch.uncovered.length > 0) text += `，${batch.uncovered.length} 个文件未覆盖`;
  } else {
    text = `AI 分 ${n} 批评审，${batch.succeeded}/${n} 批成功`;
    if (batch.uncovered.length > 0) text += `（${batch.uncovered.length} 个文件未覆盖）`;
  }
  if (batch.oversized.length > 0) text += `；其中 ${batch.oversized.length} 个超大文件内容有截断`;
  return text;
}
