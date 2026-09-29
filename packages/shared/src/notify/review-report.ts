import type { AiState, FindingSeverity } from '../constants';
import type { RenderedMessage } from '../notify';

/**
 * 评审终态「代码 Review 报告」邮件（review-result-email-report）。
 *
 * 收件人是**规则推导邮箱**（svn author 剥尾部数字 + 域名），不是平台用户——所以这里的
 * 产物走 worker 的「任意地址直发」分支（`NotifyJobData.email`），不进订阅/偏好/站内信。
 * 纯函数：全部输入显式传入（api 侧查库汇总后一次性喂进来），不从进程环境读任何东西。
 */

/** AI 意见一条（api 侧从 `review_comments` source='ai' 的 body 前缀解析而来） */
export interface ReviewReportComment {
  severity: FindingSeverity;
  message: string;
  path: string | null;
  line: number | null;
}

/** 报告的全部数据源（design D5 字段映射的输入形状） */
export interface ReviewReportInput {
  reviewId: number;
  revision: number;
  /** 终态才走到这里；非终态值属调用方契约违规，按字面渲染 */
  status: 'approved' | 'rejected';
  createdAt: string;
  decidedAt: string | null;
  aiState: AiState;
  aiEngine: string | null;
  /** `ai_state='unavailable'` 时的原因（`reviews.ai_error`） */
  aiError: string | null;
  project: { name: string; svnUrl: string };
  /** `commits.changed_files` 的长度 */
  changedFiles: number;
  /** 被指派评审人的用户名（`reviews.assignee_ids` → `users.username`） */
  assignees: string[];
  aiComments: ReviewReportComment[];
  humanComments: Array<{ author: string; body: string }>;
  verdicts: Array<{ username: string; verdict: 'approved' | 'rejected' }>;
}

/** 渲染选项：`webBaseUrl` 配了才生成「查看详情」绝对链接（邮件收件人在平台外，相对路径无意义） */
export interface ReviewReportOpts {
  webBaseUrl?: string;
}

/**
 * svn author → 规则邮箱：剥尾部数字（`[0-9]+$`，svn 用户名 = 姓名拼音 + 年月日）+ `@<域名>`。
 * 剥完为空（author 全数字 / 空白）或 domain 为空 → null，由调用方走 admin 兜底，不静默丢。
 * 结果统一小写：svn author 侧无大写惯例，小写化消掉同人的大小写拼写差。
 */
export function deriveAuthorEmail(author: string, domain: string): string | null {
  const d = domain.trim();
  if (!d) return null;
  const name = author.trim().replace(/[0-9]+$/, '');
  if (!name) return null;
  return `${name.toLowerCase()}@${d}`;
}

/** 审查结论文案：rejected 不写「不通过」——意见已给出，语义是「改完再过」（用户拍板口径） */
const CONCLUSION: Record<'approved' | 'rejected', string> = {
  approved: '通过',
  rejected: '需修改后通过',
};

/** AI 意见严重度 → 报告统计口径 */
const SEVERITY_LABEL: Record<FindingSeverity, string> = { error: '严重', warn: '一般', info: '建议' };

/**
 * 远端/上游文本（评论文本、用户名、项目名、svn_url）进正文前的归一：控制字符换空格
 * （CR/LF 不能在纯文本邮件里伪造新「段」）、连续空白折叠、超长截断。
 *
 * **不做 markdown 元字符转义**（与 `render-batch.ts` 的 `inline` 的差异是有意的）：本函数
 * 产物只进 text/plain 邮件（`email.channel` 的 `Content-Type`），没有 markdown 渲染器，
 * 转义反斜杠只会变成正文噪声。
 */
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]+/g;
const MAX_INLINE_CHARS = 200;

function clean(value: unknown): string {
  const s = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  const normalized = s.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return normalized.length > MAX_INLINE_CHARS ? `${normalized.slice(0, MAX_INLINE_CHARS)}…` : normalized;
}

/** 一条意见的明细行：`[severity] message` + 可选 `@ path:line` 锚点（与平台评论正文同前缀口径） */
function commentLine(c: ReviewReportComment): string {
  const anchor = c.path ? ` @ ${clean(c.path)}${c.line !== null ? `:${c.line}` : ''}` : '';
  return `[${c.severity}] ${clean(c.message)}${anchor}`;
}

/**
 * AI 评论正文 → 严重度 + 意见文本。正文前缀 `[error]/[warn]/[info] ` 是落库口径
 * （`ai-review.processor` 的 `composeBody`），这里反向解析给报告统计用；前缀缺失
 * （历史数据/上游漂移）防御为 `info`，不抛错——统计宁可靠底不炸报告。
 */
export function parseAiCommentBody(body: string): { severity: FindingSeverity; message: string } {
  const text = body.trim();
  const m = /^\[(error|warn|info)\]\s?/.exec(text);
  if (!m) return { severity: 'info', message: text };
  return { severity: m[1] as FindingSeverity, message: text.slice(m[0].length) };
}

/**
 * 汇总渲染一封报告。返回 `RenderedMessage`（`url` 为平台评审页绝对链接，未配 `webBaseUrl`
 * 时缺席——email 渠道只在 `url` 存在时才拼「查看详情」行）。
 *
 * 段落省略规则（无数据不硬造空段）：AI 段在 `ai_state` 非 done 且非 unavailable 时整体省略
 * （终态理论上 ai 已出结果，pending 是竞态残留）；`unavailable` 时统计行省略、原因进风险段；
 * 人工段在评论与表态都空时省略；风险段恒出现（无风险写「无」——这是报告的结论性字段）。
 */
export function renderReviewReport(input: ReviewReportInput, opts: ReviewReportOpts = {}): RenderedMessage {
  const conclusion = CONCLUSION[input.status];
  const title = `代码 Review 报告：项目「${input.project.name}」r${input.revision} ${conclusion}`;

  const reviewers = input.assignees.map(clean).filter((s) => s !== '');
  if (input.aiState === 'done' && input.aiEngine) reviewers.push(`AI 初审（${clean(input.aiEngine)}）`);

  const decided = input.decidedAt ? clean(input.decidedAt) : null;
  const lines: string[] = [
    `评审编号：#${input.reviewId}（r${input.revision}）`,
    `仓库：项目「${clean(input.project.name)}」（${clean(input.project.svnUrl)}）`,
    `变更范围：1 个提交 / ${input.changedFiles} 个变更文件`,
    `审查人：${reviewers.length > 0 ? reviewers.join('、') : '（无）'}`,
    `审查时间：${clean(input.createdAt)}${decided ? ` → ${decided}` : ''}`,
    `审查结论：${conclusion}`,
  ];

  if (input.aiState === 'done') {
    const count = (sev: FindingSeverity) => input.aiComments.filter((c) => c.severity === sev).length;
    const stat = `（${SEVERITY_LABEL.error} ${count('error')} / ${SEVERITY_LABEL.warn} ${count('warn')} / ${SEVERITY_LABEL.info} ${count('info')}）`;
    lines.push('', `【AI 审查意见】共 ${input.aiComments.length} 条${stat}`);
    for (const c of input.aiComments) lines.push(`  ${commentLine(c)}`);
    if (input.aiComments.length === 0) lines.push('  （无意见）');
  }

  if (input.humanComments.length > 0 || input.verdicts.length > 0) {
    lines.push('', '【人工审查意见】');
    for (const h of input.humanComments) lines.push(`  ${clean(h.author)}：${clean(h.body)}`);
    if (input.verdicts.length > 0) {
      const votes = input.verdicts.map((v) => `${clean(v.username)}=${CONCLUSION[v.verdict]}`);
      lines.push(`  表态：${votes.join('、')}`);
    }
  }

  const risks: string[] = input.aiComments.filter((c) => c.severity === 'error').map(commentLine);
  if (input.aiState === 'unavailable') {
    risks.push(`AI 初审不可用：${clean(input.aiError ?? '原因未知')}`);
  }
  lines.push('', '【风险与阻塞项】');
  if (risks.length === 0) lines.push('  无');
  else for (const r of risks) lines.push(`  ${r}`);

  const base = (opts.webBaseUrl ?? '').replace(/\/+$/, '');
  return {
    title,
    markdown: lines.join('\n'),
    ...(base ? { url: `${base}/reviews/${input.reviewId}` } : {}),
    level: 'info',
  };
}
