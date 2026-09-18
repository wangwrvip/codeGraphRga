import { NOTIFY_MAX_REVS_PER_MESSAGE } from './constants';
import type { CommitImpact, ImpactSymbol } from './impact';
import type { RenderedMessage } from './notify';

/** 批次内的一个 revision（watch 批次 → 一条通知的输入） */
export interface BatchRev {
  revision: number;
  author: string;
  date: string;
  message: string;
}

/** 渲染上下文。纯函数：全部输入显式传入，不从进程环境读任何东西。 */
export interface RenderCtx {
  projectName: string;
  productSlug: string;
  projectSlug: string;
  /** 评审列表页按项目过滤（design §6） */
  projectId: number;
  /** key = revision；缺项或 null 表示该 rev 没有可用影响面 */
  impacts: Record<number, CommitImpact | null>;
  /** 未配（或为空串——容器里 `${VAR:-}` 的产物）→ 生成相对链接 */
  webBaseUrl?: string;
  /** 单条消息正文最多列几个 revision；未配/为 0（falsy）→ NOTIFY_MAX_REVS_PER_MESSAGE */
  maxRevs?: number;
}

/** 影响面一行里符号/调用方各自最多列几个，超出以「…」收口 */
const MAX_INLINE = 3;

/** 评审列表页链接；带 rev 时直达该 revision 的评审 */
function reviewUrl(base: string, projectId: number, rev?: number): string {
  const query = rev === undefined ? `projectId=${projectId}` : `rev=${rev}&projectId=${projectId}`;
  return `${base}/reviews?${query}`;
}

/**
 * 符号渲染为 markdown 链接，href **直接复用上游 `buildBrowseUrl` 生成的 `symbol.url`**——
 * 不在渲染层二次拼接，避免出现两个链接事实源。
 */
function link(s: ImpactSymbol): string {
  return `[${s.name}](${s.url})`;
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

/**
 * 同批 revisions → **一条** markdown（聚合防轰炸，design §3.4）。
 * 企微/钉钉/邮件三渠道共用同一条正文，渠道实现只负责投递。
 * level 固定 'info'；alert 级消息（同步失败、引擎故障）不走本函数。
 */
export function renderBatch(revs: BatchRev[], ctx: RenderCtx): RenderedMessage {
  const base = (ctx.webBaseUrl ?? '').replace(/\/+$/, '');
  const maxRevs = ctx.maxRevs || NOTIFY_MAX_REVS_PER_MESSAGE;

  const shown = revs.slice(0, maxRevs);
  const hidden = revs.length - shown.length;

  const title = `【${ctx.projectName}】${revs.length} 个新提交`;
  const lines = [`**${title}**`];
  for (const r of shown) {
    lines.push(`- **r${r.revision}** ${r.author} · ${r.date} · ${r.message}`);
    const impact = impactLine(ctx.impacts?.[r.revision]);
    if (impact) lines.push(`  ${impact}`);
    lines.push(`  评审：[查看评审](${reviewUrl(base, ctx.projectId, r.revision)})`);
  }
  if (hidden > 0) lines.push(`…另有 ${hidden} 个提交`);

  // 用 '\n' 单换行拼接：markdown 里续行靠缩进归属列表项，正文不留空行
  return { title, markdown: lines.join('\n'), url: reviewUrl(base, ctx.projectId), level: 'info' };
}
