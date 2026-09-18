import { NOTIFY_MAX_REVS_PER_MESSAGE } from './constants';
import type { CommitImpact, ImpactSymbol } from './impact';
import type { RenderedMessage } from './notify';

/** 批次内的一个 revision（watch 批次 → 一条通知的输入） */
export interface BatchRev {
  revision: number;
  author: string;
  date: string;
  message: string;
  /**
   * AI 一句话摘要（T11，**仅供参考**，由 `notify/summary.ts` 填写）。
   *
   * 三条约定：
   * - **可选**：缺席时 `renderBatch` 的产物与本字段不存在时**逐字相同**（T9 的既有产物零变化）；
   * - 它是**增量信息**，不是替换项：原 `message` 行照旧渲染（提交信息才是事实来源）；
   * - 与 `message` 走**同一个**归一与转义口径（LLM 产出同样是不可信远端文本）。
   */
  summary?: string;
}

/** 渲染上下文。纯函数：全部输入显式传入，不从进程环境读任何东西。 */
export interface RenderCtx {
  projectName: string;
  /** 可选：当前渲染**不读取**——每条的定位链接由 `symbol.url` 提供（design §3.4），
   *  保留字段只为 T10 不必为自己的代码路径填无意义数据。 */
  productSlug?: string;
  projectSlug?: string;
  /** 评审列表页按项目过滤（design §6） */
  projectId: number;
  /** key = revision；缺项或 null 表示该 rev 没有可用影响面 */
  impacts: Record<number, CommitImpact | null>;
  /** 未配（或为空串——容器里 `${VAR:-}` 的产物）→ 生成相对链接 */
  webBaseUrl?: string;
  /** 单条消息正文最多列几个 revision；未配/为 0（falsy）→ NOTIFY_MAX_REVS_PER_MESSAGE */
  maxRevs?: number;
  /**
   * 正文字符预算（含标题行与折叠行）。未配 → 只按条数折叠，行为与不带预算时完全一致
   * （渠道侧正文不受落点约束，保持现状）；配了 → 按预算折叠 rev 条数，**产出的正文构造上
   * 就在预算内**，因此落点（`writeInbox` 的 `clip(body, INBOX_MAX_BODY)`）拿不到「静默截掉
   * 大半正文、连「另有 N 个提交」一起吃掉」的机会。站内信是未配地址用户的唯一通道，必须完整。
   */
  maxChars?: number;
}

/** 影响面一行里符号/调用方各自最多列几个，超出以「…」收口 */
const MAX_INLINE = 3;

/**
 * 单条行内远端文本（作者/时间/摘要/符号名）的字符上限。远端提交信息任意长，
 * 不能让一条 rev 独占整条正文；截断处留一个 `…` 让「这里被截过」自证。
 */
const MAX_INLINE_CHARS = 200;

/** 控制字符（C0 / DEL / C1）：CR/LF 能在正文里伪造新行（空行、列表项注入），一律换成空格。
 *  口径与 `notify/channels/errors.ts` 的 `sanitizeRemoteText` 同源（那份是**日志**用的，
 *  有 200 字符日志预算与「只进 debug」的纪律，故这里按展示用途单独实现，不反向依赖渠道内部模块）。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]+/g;

/**
 * markdown 行内活动字符：`` ` `` `*` `_` `[` `]` `(` `)` `<` `>` `~` `|` 以及 `\` 自身。
 * 一律加反斜杠转义（CommonMark 的 ASCII 标点转义），于是：
 * - `[x](url)` 变成 `\[x\]\(url\)`——`]` 与 `(` 之间被反斜杠隔开，**即使渲染器不认转义也拼不出链接**；
 * - 反引号/星号/波浪号不再能开代码、强调、删除线。
 * 没有转义的 `-`/`+`/`#` 也安全：正文换行已被折叠，message 永远落在行中间，不可能成为行首标记。
 */
const MD_ACTIVE = /[\\`*_[\]()<>~|]/g;

/** 远端/上游文本进 markdown 前的归一与转义（message、author、date、符号名**同一个口径**） */
function inline(value: unknown): string {
  const s = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  const normalized = s
    .replace(CONTROL_CHARS, ' ') // 换行/制表/控制字符 → 空格
    .replace(/\s+/g, ' ') // 连续空白折叠成单空格（保住「正文不留空行」契约）
    .replace(MD_ACTIVE, '\\$&') // markdown 元字符转义
    .trim();
  return normalized.length > MAX_INLINE_CHARS ? `${normalized.slice(0, MAX_INLINE_CHARS)}…` : normalized;
}

/** 折叠行：正文若少于全部 rev，这一行必须写出来（完整性信号） */
function foldLine(hidden: number): string {
  return `…另有 ${hidden} 个提交`;
}

/** 评审列表页链接；带 rev 时直达该 revision 的评审 */
function reviewUrl(base: string, projectId: number, rev?: number): string {
  const query = rev === undefined ? `projectId=${projectId}` : `rev=${rev}&projectId=${projectId}`;
  return `${base}/reviews?${query}`;
}

/**
 * 符号渲染为 markdown 链接，href **直接复用上游 `buildBrowseUrl` 生成的 `symbol.url`**——
 * 不在渲染层二次拼接，避免出现两个链接事实源。
 *
 * 链接文本与 message 走**同一个**转义口径（`inline`）：C++ 的 `operator[]` 之类符号名会提前
 * 闭合链接文本。`url` 不是可安全嵌进 `(...)` 的字符串（缺失/非字符串/含空白或括号）时
 * **降级为纯文本**，绝不渲染出 `(undefined)`，也不让 url 里的 `)` 逃出链接。
 */
function link(s: ImpactSymbol): string {
  const name = inline(s.name);
  const url = s.url;
  if (typeof url !== 'string' || url === '' || /[\s()<>]/.test(url)) return name;
  return `[${name}](${url})`;
}

function joinSymbols(symbols: ImpactSymbol[]): string {
  const shown = symbols.slice(0, MAX_INLINE).map(link).join('、');
  return symbols.length > MAX_INLINE ? `${shown}…` : shown;
}

/**
 * 影响面摘要：`影响面：<符号>` + `主要调用方：<callers>`（各自可有可无）。
 * `impact` 缺失、`level==='unavailable'`、或符号与调用方都为空（文件级降级）→ 返回空串，
 * 由调用方整段省略（**不留空行、不写「不可用」**）。
 */
function impactLine(impact: CommitImpact | null | undefined): string {
  if (!impact || impact.level === 'unavailable') return '';
  const symbols = impact.files.flatMap((f) => f.symbols ?? []);
  const callers = impact.files.flatMap((f) => f.callers ?? []);
  const parts: string[] = [];
  if (symbols.length > 0) parts.push(`影响面：${joinSymbols(symbols)}`);
  if (callers.length > 0) parts.push(`主要调用方：${joinSymbols(callers)}`);
  return parts.join('；');
}

/** AI 摘要行的固定标记：摘要只作参考，必须让人一眼看出它不是提交信息本身（design §10 的风险对策） */
const AI_SUMMARY_NOTE = 'AI 摘要仅供参考';

/**
 * 单条 revision 的正文块（不含前导换行）：rev 行 + 可选 AI 摘要行 + 可选影响面行 + 评审链接行。
 * 远端文本一律经 `inline` 归一与转义后再拼。
 */
function revBlock(r: BatchRev, impacts: RenderCtx['impacts'], base: string, projectId: number): string {
  const lines = [`- **r${r.revision}** ${inline(r.author)} · ${inline(r.date)} · ${inline(r.message)}`];
  // AI 摘要**不得覆盖**原 message**：原行照旧，摘要另起一行并自带「仅供参考」标记。
  // 空白摘要视为没有（否则会渲染出一行只有标记的空摘要）。
  if (typeof r.summary === 'string' && r.summary.trim() !== '') {
    lines.push(`  AI 摘要：${inline(r.summary)}（${AI_SUMMARY_NOTE}）`);
  }
  const impact = impactLine(impacts?.[r.revision]);
  if (impact) lines.push(`  ${impact}`);
  lines.push(`  评审：[查看评审](${reviewUrl(base, projectId, r.revision)})`);
  return lines.join('\n');
}

/**
 * 同批 revisions → **一条** markdown（聚合防轰炸，design §3.4）。
 * 企微/钉钉/邮件三渠道共用同一条正文，渠道实现只负责投递。
 * level 固定 'info'；alert 级消息（同步失败、引擎故障）不走本函数。
 *
 * 折叠有两个轴：条数（`maxRevs`，默认 20）与字符预算（`maxChars`，可选）。任一轴切掉了 rev，
 * 正文就多一行「…另有 N 个提交」——**预算的账把这一行也算在内**，所以给了预算时正文
 * 构造上就在预算内，落点截断不会吃掉完整性信号（见 RenderCtx.maxChars）。
 */
export function renderBatch(revs: BatchRev[], ctx: RenderCtx): RenderedMessage {
  const base = (ctx.webBaseUrl ?? '').replace(/\/+$/, '');
  const maxRevs = ctx.maxRevs || NOTIFY_MAX_REVS_PER_MESSAGE;
  // 0 / 负数 / NaN 一律等同于「没给预算」：真值判断（T5 教训），不给落点约束时行为不变
  const budget = typeof ctx.maxChars === 'number' && ctx.maxChars > 0 ? ctx.maxChars : undefined;

  const title = `【${ctx.projectName}】${revs.length} 个新提交`;
  const header = `**${title}**`;
  const blocks: string[] = [];
  let used = header.length;

  for (const r of revs) {
    if (blocks.length >= maxRevs) break;
    const block = revBlock(r, ctx.impacts, base, ctx.projectId);
    if (budget !== undefined) {
      // 预留折叠行的位置：它必须在预算内，否则「还有更多」这条信号自己就被挤掉了
      const hiddenIfStop = revs.length - (blocks.length + 1);
      const reserve = hiddenIfStop > 0 ? foldLine(hiddenIfStop).length + 1 : 0;
      if (used + block.length + 1 + reserve > budget) break;
    }
    blocks.push(block);
    used += block.length + 1; // '\n' + block
  }

  const hidden = revs.length - blocks.length;
  const lines = [header, ...blocks];
  if (hidden > 0) lines.push(foldLine(hidden));

  // 用 '\n' 单换行拼接：markdown 里续行靠缩进归属列表项，正文不留空行
  return { title, markdown: lines.join('\n'), url: reviewUrl(base, ctx.projectId), level: 'info' };
}
