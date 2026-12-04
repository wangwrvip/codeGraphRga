import { describe, expect, it } from 'vitest';
import {
  isNotificationResendEmailPayload,
  parseLegacyReviewReportFallback,
  REVIEW_REPORT_FALLBACK_TITLE_PREFIX,
} from './resend';

const TOKEN = 'kbr_' + 'A'.repeat(43);
const URL = `http://192.168.9.77:8080/reviews/12?token=${TOKEN}`;
const REPORT = [
  '评审编号：#12（r4156）',
  '仓库：项目「fgv100」（https://svn.example.com/fgv100）',
  '变更范围：1 个提交 / 23 个变更文件',
  '审查人：wushichuan、AI 初审（llm-rag）',
  '审查时间：2026-09-29T02:00:00.000Z → 2026-09-29T03:30:00.000Z',
  '审查结论：通过',
].join('\n');

function legacyBody(report = REPORT, url = URL): string {
  return `收件人 wangwenrong 的评审报告邮件未能发出（email 渠道重试耗尽：SMTP 535），请人工转达。\n\n${report}\n\n查看详情：${url}`;
}

describe('parseLegacyReviewReportFallback', () => {
  it('完整正文 → 解析出地址、邮件标题、报告正文与 token 链接', () => {
    const payload = parseLegacyReviewReportFallback(`${REVIEW_REPORT_FALLBACK_TITLE_PREFIX}代码 Review 报告：项目「fgv100」r4156 通过`, legacyBody());
    expect(payload).toEqual({
      kind: 'email',
      address: 'wangwenrong',
      title: '代码 Review 报告：项目「fgv100」r4156 通过',
      body: REPORT,
      url: URL,
    });
  });

  it('链接被截断（token 不足 43 位）→ null，不显示按钮', () => {
    expect(parseLegacyReviewReportFallback(`${REVIEW_REPORT_FALLBACK_TITLE_PREFIX}t`, legacyBody(REPORT, URL.slice(0, -5)))).toBeNull();
  });

  it('链接缺失 / 正文结构不匹配 → null', () => {
    expect(parseLegacyReviewReportFallback(`${REVIEW_REPORT_FALLBACK_TITLE_PREFIX}t`, `收件人 a 的评审报告邮件未能发出（x），请人工转达。\n\n${REPORT}`)).toBeNull();
    expect(parseLegacyReviewReportFallback(`${REVIEW_REPORT_FALLBACK_TITLE_PREFIX}t`, '随便一段正文')).toBeNull();
  });

  it('标题不是兜底前缀 → null（其它通知不可重发）', () => {
    expect(parseLegacyReviewReportFallback('评审通过：项目 r1', legacyBody())).toBeNull();
  });

  it('地址为空 / 报告为空 → null', () => {
    expect(parseLegacyReviewReportFallback(`${REVIEW_REPORT_FALLBACK_TITLE_PREFIX}t`, legacyBody(REPORT, URL).replace('收件人 wangwenrong', '收件人 '))).toBeNull();
    expect(parseLegacyReviewReportFallback(`${REVIEW_REPORT_FALLBACK_TITLE_PREFIX}t`, legacyBody(''))).toBeNull();
  });
});

describe('isNotificationResendEmailPayload', () => {
  it('合法载荷通过；kind/address/title/body/url 类型不符一律拒绝', () => {
    expect(isNotificationResendEmailPayload({ kind: 'email', address: 'a', title: 't', body: 'b', url: URL })).toBe(true);
    expect(isNotificationResendEmailPayload({ kind: 'email', address: '', title: 't', body: 'b' })).toBe(false);
    expect(isNotificationResendEmailPayload({ kind: 'other', address: 'a', title: 't', body: 'b' })).toBe(false);
    expect(isNotificationResendEmailPayload({ kind: 'email', address: 'a', title: 1, body: 'b' })).toBe(false);
    expect(isNotificationResendEmailPayload(null)).toBe(false);
  });
});
