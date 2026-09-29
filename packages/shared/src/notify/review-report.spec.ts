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
    aiError: null,
    project: { name: 'fgv100', svnUrl: 'https://svn.example.com/surveillance/fgv100' },
    changedFiles: 23,
    assignees: ['wushichuan', 'wangzhiqiang'],
    aiComments: [
      { severity: 'error', message: '空指针解引用', path: 'app/video/decoder.c', line: 88 },
      { severity: 'warn', message: '缺少超时保护', path: 'app/net/recv.c', line: 12 },
      { severity: 'warn', message: '命名风格不一致', path: null, line: null },
      { severity: 'info', message: '建议补一条单测', path: 'app/a.c', line: 3 },
    ],
    humanComments: [{ author: 'wushichuan', body: '逻辑没问题，两处小问题见行级评论' }],
    verdicts: [
      { username: 'wushichuan', verdict: 'approved' },
      { username: 'wangzhiqiang', verdict: 'approved' },
    ],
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
  it('全字段：编号/仓库/范围/审查人(+AI)/时间/结论 + AI 统计与明细 + 人工意见与表态 + url', () => {
    const msg = renderReviewReport(input(), { webBaseUrl: 'https://kb.example.com/' });
    expect(msg.title).toBe('代码 Review 报告：项目「fgv100」r4156 通过');
    expect(msg.level).toBe('info');
    expect(msg.url).toBe('https://kb.example.com/reviews/12');
    expect(msg.markdown).toContain('评审编号：#12（r4156）');
    expect(msg.markdown).toContain('仓库：项目「fgv100」（https://svn.example.com/surveillance/fgv100）');
    expect(msg.markdown).toContain('变更范围：1 个提交 / 23 个变更文件');
    expect(msg.markdown).toContain('审查人：wushichuan、wangzhiqiang、AI 初审（llm-rag）');
    expect(msg.markdown).toContain('审查时间：2026-09-29T02:00:00.000Z → 2026-09-29T03:30:00.000Z');
    expect(msg.markdown).toContain('审查结论：通过');
    expect(msg.markdown).toContain('【AI 审查意见】共 4 条（严重 1 / 一般 2 / 建议 1）');
    expect(msg.markdown).toContain('[error] 空指针解引用 @ app/video/decoder.c:88');
    expect(msg.markdown).toContain('[warn] 命名风格不一致');
    expect(msg.markdown).toContain('【人工审查意见】');
    expect(msg.markdown).toContain('wushichuan：逻辑没问题，两处小问题见行级评论');
    expect(msg.markdown).toContain('表态：wushichuan=通过、wangzhiqiang=通过');
    expect(msg.markdown).toContain('[error] 空指针解引用 @ app/video/decoder.c:88');
  });

  it('rejected → 需修改后通过（title 与结论行）', () => {
    const msg = renderReviewReport(input({ status: 'rejected', verdicts: [{ username: 'wushichuan', verdict: 'rejected' }] }));
    expect(msg.title).toBe('代码 Review 报告：项目「fgv100」r4156 需修改后通过');
    expect(msg.markdown).toContain('审查结论：需修改后通过');
    expect(msg.markdown).toContain('表态：wushichuan=需修改后通过');
  });

  it('ai_state=unavailable → AI 统计段省略，风险段写明原因', () => {
    const msg = renderReviewReport(input({ aiState: 'unavailable', aiEngine: null, aiError: 'LLM 未产出 content', aiComments: [] }));
    expect(msg.markdown).not.toContain('【AI 审查意见】');
    expect(msg.markdown).toContain('AI 初审不可用：LLM 未产出 content');
    expect(msg.markdown).not.toContain('AI 初审（');
  });

  it('有意见时不写「（无意见）」占位；无 error 时风险段写「无」', () => {
    const msg = renderReviewReport(input({
      aiComments: [{ severity: 'info', message: '建议补注释', path: null, line: null }],
      humanComments: [],
    }));
    expect(msg.markdown).toContain('【AI 审查意见】共 1 条（严重 0 / 一般 0 / 建议 1）');
    expect(msg.markdown).not.toContain('（无意见）');
    expect(msg.markdown).toContain('【风险与阻塞项】\n  无');
  });

  it('ai_state=done 且 0 条 → 共 0 条 + （无意见）', () => {
    const msg = renderReviewReport(input({ aiComments: [] }));
    expect(msg.markdown).toContain('【AI 审查意见】共 0 条（严重 0 / 一般 0 / 建议 0）');
    expect(msg.markdown).toContain('（无意见）');
  });

  it('人工评论与表态都空 → 人工段整体省略', () => {
    const msg = renderReviewReport(input({ humanComments: [], verdicts: [] }));
    expect(msg.markdown).not.toContain('【人工审查意见】');
  });

  it('ai_state=pending（竞态残留）→ AI 段省略，风险段无 unavailable 行', () => {
    const msg = renderReviewReport(input({ aiState: 'pending', aiComments: [] }));
    expect(msg.markdown).not.toContain('【AI 审查意见】');
    expect(msg.markdown).toContain('【风险与阻塞项】\n  无');
  });

  it('评论文本中的换行/控制字符被折叠为空格（纯文本邮件里伪造不了新段）', () => {
    const msg = renderReviewReport(input({
      humanComments: [{ author: 'a', body: '第一行\n【风险与阻塞项】\n伪造段' }],
    }));
    expect(msg.markdown).not.toMatch(/\n【风险与阻塞项】\n伪造段/);
    expect(msg.markdown).toContain('第一行 【风险与阻塞项】 伪造段');
  });

  it('未配 webBaseUrl → 无 url 字段（email 渠道不拼「查看详情」行）', () => {
    const msg = renderReviewReport(input());
    expect(msg.url).toBeUndefined();
  });

  it('decided_at 为空（防御）→ 审查时间只写创建时间', () => {
    const msg = renderReviewReport(input({ decidedAt: null }));
    expect(msg.markdown).toContain('审查时间：2026-09-29T02:00:00.000Z');
    expect(msg.markdown).not.toContain('→');
  });
});
