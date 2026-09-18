import { describe, expect, it } from 'vitest';
import { canTransition, transitionPatch } from './state-machine';

/** 三值目标（终审两值 + 中间态一值），用例里反复用到 */
const ALL = ['reviewing', 'approved', 'rejected'] as const;

describe('canTransition：允许的流转（pending → *；reviewing → 终审两值；终态 → 无）', () => {
  it("canTransition('pending','reviewing'|'approved'|'rejected') 全为 true", () => {
    expect(canTransition('pending', 'reviewing')).toBe(true);
    expect(canTransition('pending', 'approved')).toBe(true);
    expect(canTransition('pending', 'rejected')).toBe(true);
  });

  it("canTransition('reviewing','approved'|'rejected') 为 true；('reviewing','reviewing') 为 false", () => {
    expect(canTransition('reviewing', 'approved')).toBe(true);
    expect(canTransition('reviewing', 'rejected')).toBe(true);
    // 已经在评审中，不接受重复进入 reviewing（避免「再拉一次」把 decided_* 洗掉）
    expect(canTransition('reviewing', 'reviewing')).toBe(false);
  });

  it("canTransition('approved', *) 与 ('rejected', *) 全为 false", () => {
    for (const to of ALL) {
      expect(canTransition('approved', to)).toBe(false);
      expect(canTransition('rejected', to)).toBe(false);
    }
  });
});

describe('transitionPatch：依次落 status/decided_at/decided_by 的补丁（纯函数）', () => {
  const at = new Date('2026-09-18T00:00:00Z');

  it("transitionPatch('pending','approved',7,new Date('2026-09-18T00:00:00Z')) → { status:'approved', decidedAt:…, decidedBy:7 }", () => {
    expect(transitionPatch('pending', 'approved', 7, at)).toStrictEqual({
      status: 'approved',
      decidedAt: at,
      decidedBy: 7,
    });
    // 直接终审（跳过 reviewing）同样算终审：decided_* 照落
    expect(transitionPatch('reviewing', 'rejected', 9, at)).toStrictEqual({
      status: 'rejected',
      decidedAt: at,
      decidedBy: 9,
    });
  });

  it("transitionPatch('pending','reviewing',7,…) → { status:'reviewing' }，不含 decidedAt/decidedBy（未终审不记决策人）", () => {
    expect(transitionPatch('pending', 'reviewing', 7, at)).toStrictEqual({ status: 'reviewing' });
  });
});
