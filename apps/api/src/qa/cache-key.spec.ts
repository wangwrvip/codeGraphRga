import { describe, expect, it } from 'vitest';
import type { QaHistoryTurn } from './assemble-context';
import { historyFingerprint, isRepeatOfLast, normalizeQuestion, qaCacheKey, shouldReplayRepeat, NOT_FOUND_TEXT } from './cache-key';

/**
 * §5.5 缓存键语义：
 * 1. 问题归一（trim + 连续空白折叠）让「多打了一个空格的同问题」命中同一键；
 * 2. 指纹覆盖被纳入 prompt 的先前轮次——同首问不同会话互相命中（空历史同一指纹）；
 * 3. 键任一输入变化必须变（revision 前进天然失效）；重复短路是归一后的逐字比较。
 */
describe('normalizeQuestion', () => {
  it("normalizeQuestion('  a   b ') === 'a b'（trim + 连续空白折叠为单空格）", () => {
    expect(normalizeQuestion('  a   b ')).toBe('a b');
    expect(normalizeQuestion('怎么\t配置\n\n录像？')).toBe('怎么 配置 录像？');
  });
});

describe('historyFingerprint', () => {
  it('空序列有稳定指纹；同序列两次一致；role 或 content 任一不同 → 指纹不同；均为 64 位十六进制', () => {
    const empty1 = historyFingerprint([]);
    const empty2 = historyFingerprint([]);
    expect(empty1).toBe(empty2);
    expect(empty1).toMatch(/^[0-9a-f]{64}$/);

    const a: QaHistoryTurn[] = [
      { role: 'user', content: '怎么配置录像？' },
      { role: 'assistant', content: '调用 [[picStore]]。' },
    ];
    expect(historyFingerprint(a)).toBe(historyFingerprint([...a]));
    expect(historyFingerprint(a)).not.toBe(empty1);

    const roleChanged: QaHistoryTurn[] = [{ role: 'assistant', content: '怎么配置录像？' }];
    const contentChanged: QaHistoryTurn[] = [{ role: 'user', content: '怎么配置录像计划？' }];
    expect(historyFingerprint(roleChanged)).not.toBe(historyFingerprint([{ role: 'user', content: '怎么配置录像？' }]));
    expect(historyFingerprint(contentChanged)).not.toBe(historyFingerprint([{ role: 'user', content: '怎么配置录像？' }]));
  });
});

describe('qaCacheKey', () => {
  it('任一输入（问题/项目/maxRev/指纹）变 → 键变；全部同 → 键同；长度恒 64', () => {
    const base = qaCacheKey('怎么配置录像', 3, 4156, 'f'.repeat(64));
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(base).toHaveLength(64);
    expect(qaCacheKey('怎么配置录像', 3, 4156, 'f'.repeat(64))).toBe(base);

    expect(qaCacheKey('怎么配置录像计划', 3, 4156, 'f'.repeat(64))).not.toBe(base);
    expect(qaCacheKey('怎么配置录像', 4, 4156, 'f'.repeat(64))).not.toBe(base);
    expect(qaCacheKey('怎么配置录像', 3, 4157, 'f'.repeat(64))).not.toBe(base);
    expect(qaCacheKey('怎么配置录像', 3, 4156, '0'.repeat(64))).not.toBe(base);
    // maxRev 为 null（无提交）与有值是不同知识状态 → 键必不同
    expect(qaCacheKey('怎么配置录像', 3, null, 'f'.repeat(64))).not.toBe(base);
    expect(qaCacheKey('怎么配置录像', 3, null, 'f'.repeat(64))).toBe(qaCacheKey('怎么配置录像', 3, null, 'f'.repeat(64)));
  });
});

describe('isRepeatOfLast', () => {
  it('归一后逐字相同 → true（含首尾空白差异）；不同 → false；lastUserContent=null → false', () => {
    expect(isRepeatOfLast('怎么配置录像？', '怎么配置录像？')).toBe(true);
    // 首尾空白与连续空白折叠后相同的两问 → true（内部空白结构不同的两问 → false）
    expect(isRepeatOfLast('  怎么配置录像？  ', '怎么配置录像？')).toBe(true);
    expect(isRepeatOfLast('怎么\t配置\n录像？', '怎么 配置 录像？')).toBe(true);
    expect(isRepeatOfLast('怎么配置录像？', '怎么  配置录像？')).toBe(false);
    expect(isRepeatOfLast('怎么配置录像？', null)).toBe(false);
  });
});

describe('shouldReplayRepeat', () => {
  it('重复且上一答正常 → true（回放上一轮答案，零 LLM）', () => {
    expect(shouldReplayRepeat(true, { content: '核心实现见 [[StoreMgr]]，负责存储管理。', degraded: false })).toBe(true);
  });

  it('重复但上一答 degraded → false（降级答案放行重跑：回放失败答案会把它钉死成「永远答不上」）', () => {
    expect(shouldReplayRepeat(true, { content: 'AI 回答暂不可用，以下为检索到的相关符号（纯检索降级）。', degraded: true })).toBe(false);
  });

  it('重复但上一答是「未找到」固定文案 → false（第三级终态不是可回放的答案，重跑才有机会命中）', () => {
    expect(shouldReplayRepeat(true, { content: NOT_FOUND_TEXT, degraded: false })).toBe(false);
    // 内容只是碰巧相似而非逐字固定文案 → 仍按正常答案回放（判定只认固定文案本身）
    expect(shouldReplayRepeat(true, { content: `${NOT_FOUND_TEXT}（补充说明）`, degraded: false })).toBe(true);
  });

  it('非重复 → false；上一答不存在（null）→ false（照常走流水线）', () => {
    expect(shouldReplayRepeat(false, { content: '任意历史答案', degraded: false })).toBe(false);
    expect(shouldReplayRepeat(false, null)).toBe(false);
    expect(shouldReplayRepeat(true, null)).toBe(false);
  });
});
