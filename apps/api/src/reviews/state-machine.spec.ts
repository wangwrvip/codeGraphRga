import { describe, expect, it } from 'vitest';
import { aggregate, isDecided, TRANSITION_TARGETS } from './state-machine';

describe('TRANSITION_TARGETS 收敛', () => {
  it("只有 approved/rejected（'reviewing' 目标废止）", () => {
    expect([...TRANSITION_TARGETS]).toEqual(['approved', 'rejected']);
  });
});

describe('isDecided', () => {
  it.each([
    ['pending', false], ['reviewing', false], ['approved', true], ['rejected', true],
  ] as const)('%s → %s', (status, expected) => {
    expect(isDecided(status)).toBe(expected);
  });
});

describe('aggregate', () => {
  const v = (userId: number, verdict: 'approved' | 'rejected') => ({ userId, verdict });

  it('首票：pending → reviewing（未定稿）', () => {
    expect(aggregate({ status: 'pending', assigneeIds: [7, 8], verdicts: [v(7, 'approved')] }))
      .toEqual({ status: 'reviewing', decided: false });
  });
  it('部分表态：reviewing 保持非终态', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [7, 8], verdicts: [v(7, 'approved')] }))
      .toEqual({ status: 'reviewing', decided: false });
  });
  it('全票通过 → approved（decided）', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [7, 8], verdicts: [v(7, 'approved'), v(8, 'approved')] }))
      .toEqual({ status: 'approved', decided: true });
  });
  it('一票否决 → 立即 rejected（decided），即使他人已通过', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [7, 8], verdicts: [v(7, 'approved'), v(8, 'rejected')] }))
      .toEqual({ status: 'rejected', decided: true });
  });
  it('单人退化：一票即终态（通过/驳回两向）', () => {
    expect(aggregate({ status: 'pending', assigneeIds: [7], verdicts: [v(7, 'approved')] }))
      .toEqual({ status: 'approved', decided: true });
    expect(aggregate({ status: 'pending', assigneeIds: [7], verdicts: [v(7, 'rejected')] }))
      .toEqual({ status: 'rejected', decided: true });
  });
  it('空名单：无人可表态，永不 decided（pending 兜底升 reviewing）', () => {
    expect(aggregate({ status: 'pending', assigneeIds: [], verdicts: [] }))
      .toEqual({ status: 'reviewing', decided: false });
  });
  it('非 assignee 表态不参与聚合（交集口径，防口径漂移）', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [1], verdicts: [v(1, 'approved'), v(9, 'rejected')] }))
      .toEqual({ status: 'approved', decided: true });
  });
  it('重复指派 id：全票按去重人数计（UNIQUE(review_id,user_id) 下 votes 上限=去重人数）', () => {
    // 写侧不拒绝重复指派（review-routes/projects PATCH 可落 [7,7]）；按未去重基数会永久卡 reviewing
    expect(aggregate({ status: 'reviewing', assigneeIds: [7, 7], verdicts: [v(7, 'approved')] }))
      .toEqual({ status: 'approved', decided: true });
  });
});
