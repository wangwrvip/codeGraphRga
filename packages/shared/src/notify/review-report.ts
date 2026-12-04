import type { AiState, FindingSeverity } from '../constants';
import type { RenderedMessage } from '../notify';

/**
 * 评审终态「代码 Review 报告」邮件（review-result-email-report / review-share-token）。
 *
 * 收件人是**规则推导邮箱**（svn author 剥尾部数字 + 域名），不是平台用户——所以这里的
 * 产物走 worker 的「任意地址直发」分支（`NotifyJobData.email`），不进订阅/偏好/站内信。
 * 纯函数：全部输入显式传入（api 侧查库汇总后一次性喂进来），不从进程环境读任何东西。
 *
 * review-share-token 起正文只保留六行摘要（用户拍板：不再附 AI/人工意见与风险明细）；
 * 评审详情交给带 token 的只读链接，纯函数不生成 token，只接收调用方拼好的 `detailUrl`。
 */

/** 报告的全部数据源（字段只保留六行摘要所需；评论/表态明细不进邮件） */
export interface ReviewReportInput {
  reviewId: number;
  revision: number;
  /** 终态才走到这里；非终态值属调用方契约违规，按字面渲染 */
  status: 'approved' | 'rejected';
  createdAt: string;
  decidedAt: string | null;
  aiState: AiState;
  aiEngine: string | null;
  project: { name: string; svnUrl: string };
  /** `commits.changed_files` 的长度 */
  changedFiles: number;
  /** 被指派评审人的用户名（`reviews.assignee_ids` → `users.username`） */
  assignees: string[];
}

/** 渲染选项：`detailUrl` 由调用方拼好（含分享 token），纯函数不碰 token */
export interface ReviewReportOpts {
  detailUrl?: string;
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

/**
 * 远端/上游文本（用户名、项目名、svn_url）进正文前的归一：控制字符换空格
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

/**
 * AI 评论正文 → 严重度 + 意见文本。正文前缀 `[error]/[warn]/[info] ` 是落库口径
 * （`ai-review.processor` 的 `composeBody`），前端 AI 分级与报告统计共用本解析；
 * 前缀缺失（历史数据/上游漂移）防御为 `info`，不抛错。
 */
export function parseAiCommentBody(body: string): { severity: FindingSeverity; message: string } {
  const text = body.trim();
  const m = /^\[(error|warn|info)\]\s?/.exec(text);
  if (!m) return { severity: 'info', message: text };
  return { severity: m[1] as FindingSeverity, message: text.slice(m[0].length) };
}

/**
 * 汇总渲染一封六行报告。返回 `RenderedMessage`（`url` 为带分享 token 的评审页绝对链接，
 * 由调用方通过 `detailUrl` 传入；未传时缺席——email 渠道只在 `url` 存在时才拼「查看详情」行）。
 *
 * 正文顺序固定：编号、仓库、变更范围、审查人、审查时间、审查结论。
 * 审查人 = 被指派评审人用户名，AI 初审完成且引擎已知时追加「AI 初审（<engine>）」。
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

  const detailUrl = opts.detailUrl?.trim();
  return {
    title,
    markdown: lines.join('\n'),
    ...(detailUrl ? { url: detailUrl } : {}),
    level: 'info',
  };
}
