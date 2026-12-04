import { describe, expect, it } from 'vitest';
import { deriveAuthorEmail, renderReviewReport, type ReviewReportInput } from './review-report';

/** 最小可用输入（各用例按需覆盖字段） */
function input(over: Partial<ReviewReportInput> = {}): ReviewReportInput {
  return {
    reviewId: 12,
    revision: 4156,
    status: 'approved',
    createdAt: '2026-09-29T02:00:00.000Z',
    decidedAt: '2026-09-29T03:30:00.000Z',
    aiState: 'done',
    aiEngine: 'llm-rag',
    project: { name: 'fgv100', svnUrl: 'https://svn.example.com/surveillance/fgv100' },
    changedFiles: 23,
    assignees: ['wushichuan', 'wangzhiqiang'],
    ...over,
  };
}

describe('deriveAuthorEmail', () => {
  it('姓名拼音+年月日 → 剥尾部数字 + 域名', () => {
    expect(deriveAuthorEmail('wangwenrong260601', 'four-faith.com')).toBe('wangwenrong@four-faith.com');
  });

  it('author 全数字（剥完为空）→ null', () => {
    expect(deriveAuthorEmail('260601', 'four-faith.com')).toBeNull();
  });

  it('空串 / 空白 author → null', () => {
    expect(deriveAuthorEmail('', 'four-faith.com')).toBeNull();
    expect(deriveAuthorEmail('   ', 'four-faith.com')).toBeNull();
  });

  it('大写拼音统一小写；域名两侧空白剥掉', () => {
    expect(deriveAuthorEmail('WangWenRong123', ' four-faith.com ')).toBe('wangwenrong@four-faith.com');
  });

  it('域名未配置（空/空白）→ null（功能关闭态的防御）', () => {
    expect(deriveAuthorEmail('wangwenrong260601', '')).toBeNull();
    expect(deriveAuthorEmail('wangwenrong260601', '   ')).toBeNull();
  });

  it('中段数字保留，只剥尾部连续数字', () => {
    expect(deriveAuthorEmail('wang123wen456', 'x.com')).toBe('wang123wen@x.com');
  });
});

describe('renderReviewReport', () => {
  it('正文恰好六行：编号/仓库/范围/审查人(+AI)/时间/结论；url 取 detailUrl', () => {
    const msg = renderReviewReport(input(), { detailUrl: 'https://kb.example.com/reviews/12?token=kbr_abc' });

    expect(msg.title).toBe('代码 Review 报告：项目「fgv100」r4156 通过');
    expect(msg.level).toBe('info');
    expect(msg.url).toBe('https://kb.example.com/reviews/12?token=kbr_abc');
    expect(msg.markdown).toBe([
      '评审编号：#12（r4156）',
      '仓库：项目「fgv100」（https://svn.example.com/surveillance/fgv100）',
      '变更范围：1 个提交 / 23 个变更文件',
      '审查人：wushichuan、wangzhiqiang、AI 初审（llm-rag）',
      '审查时间：2026-09-29T02:00:00.000Z → 2026-09-29T03:30:00.000Z',
      '审查结论：通过',
    ].join('\n'));
  });

  it('不再输出 AI 意见、人工意见、风险与阻塞项任何段落', () => {
    const msg = renderReviewReport(input());
    expect(msg.markdown).not.toContain('【AI 审查意见】');
    expect(msg.markdown).not.toContain('【人工审查意见】');
    expect(msg.markdown).not.toContain('【风险与阻塞项】');
    expect(msg.markdown.split('\n')).toHaveLength(6);
  });

  it('rejected → 需修改后通过（title 与结论行）', () => {
    const msg = renderReviewReport(input({ status: 'rejected' }));
    expect(msg.title).toBe('代码 Review 报告：项目「fgv100」r4156 需修改后通过');
    expect(msg.markdown).toContain('审查结论：需修改后通过');
  });

  it('ai_state 非 done → 审查人不追加 AI；无指派人 → （无）', () => {
    const msg = renderReviewReport(input({ aiState: 'unavailable', aiEngine: 'llm-rag', assignees: [] }));
    expect(msg.markdown).toContain('审查人：（无）');
    expect(msg.markdown).not.toContain('AI 初审（');
  });

  it('decidedAt 缺失 → 审查时间只有 createdAt', () => {
    const msg = renderReviewReport(input({ decidedAt: null }));
    expect(msg.markdown).toContain('审查时间：2026-09-29T02:00:00.000Z\n');
  });

  it('未传 detailUrl → url 缺席（email 渠道不拼查看详情）', () => {
    const msg = renderReviewReport(input());
    expect(msg.url).toBeUndefined();
  });

  it('detailUrl 为空白 → 视为未配置', () => {
    const msg = renderReviewReport(input(), { detailUrl: '   ' });
    expect(msg.url).toBeUndefined();
  });
});
