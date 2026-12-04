import { describe, expect, it } from 'vitest';
import {
  applyAllRead, applyRowRead, countUnread, hasUnread, markAllDisabled, resendVisible, type NotificationRowView,
} from './notification-list';

const row = (over: Partial<NotificationRowView>): NotificationRowView => ({
  id: 1, title: 't', body: 'b', link: null, level: 'info', readAt: null, createdAt: '2026-09-18T00:00:00.000Z', projectId: null, canResend: false,
  ...over,
});

/**
 * 通知中心列表的**纯逻辑**（从 SFC 里搬出来）。
 *
 * 本仓 `.vue` 不做单测（无 jsdom/@vue/test-utils，`vitest.config.ts` 是 `environment: 'node'`），
 * 故「标已读后本地行状态与未读计数如何同步」必须做成纯函数才拿得到真实断言。
 *
 * 这块逻辑对应一次**真实用户可触发**的缺陷：`open()` 的成功回调只递减 `page.unread`、
 * 不写回该行的 `readAt`，而 `n` 是 `page.items` 的元素 ⇒ 守卫 `if (!n.readAt)` 恒真 ⇒
 * 用户每点一次同一行就再减 1，且未读高亮永不清除、`全部已读` 按钮会在服务端仍有未读时被误禁用。
 * 把两件事合并进一个函数，使「只做其一」在类型与测试层面都不可能发生。
 */
describe('通知列表本地状态同步', () => {
  describe('applyRowRead：标一条已读', () => {
    it('把该行 readAt 写成时间戳（否则守卫恒真、重复递减）', () => {
      const items = [row({ id: 1 }), row({ id: 2 })];
      const next = applyRowRead(items, 1, '2026-09-18T10:00:00.000Z');

      expect(next[0].readAt).toBe('2026-09-18T10:00:00.000Z');
      // 只动目标行
      expect(next[1].readAt).toBeNull();
    });

    it('未读计数同步减 1', () => {
      const items = [row({ id: 1 }), row({ id: 2 })];
      expect(countUnread(applyRowRead(items, 1, 'TS'))).toBe(1);
    });

    it('【重复点击】同一行再点一次不再递减——这是缺陷的直接复现', () => {
      // 两次「点开同一行」：第一次已读，第二次因该行 readAt 不再是 null，应被跳过
      const once = applyRowRead([row({ id: 1 }), row({ id: 2 })], 1, 'TS-1');
      const twice = applyRowRead(once, 1, 'TS-2');

      expect(countUnread(once)).toBe(1);
      expect(countUnread(twice)).toBe(1);          // 不是 0
      expect(twice[0].readAt).toBe('TS-1');        // 首次阅读时间不被重写
    });

    it('已是已读的行 → 原样返回（同一引用，避免无谓重渲染）', () => {
      const items = [row({ id: 1, readAt: 'TS-0' })];
      expect(applyRowRead(items, 1, 'TS-1')).toBe(items);
    });

    it('id 不在列表里（例如列表已翻页）→ 原样返回，不凭空扣计数', () => {
      const items = [row({ id: 1 }), row({ id: 2 })];
      expect(applyRowRead(items, 999, 'TS')).toBe(items);
    });

    it('不修改入参数组（纯函数：Vue 的响应式追踪依赖「换引用」触发重渲染）', () => {
      const items = [row({ id: 1 })];
      applyRowRead(items, 1, 'TS');
      expect(items[0].readAt).toBeNull();
    });
  });

  describe('applyAllRead：全部已读', () => {
    it('把所有行标为已读，未读计数归 0', () => {
      const next = applyAllRead([row({ id: 1 }), row({ id: 2, readAt: 'OLD' })], 'TS');
      expect(countUnread(next)).toBe(0);
      // 已读行的首次阅读时间不被重写（与服务端 read_at IS NULL 的口径一致）
      expect(next[1].readAt).toBe('OLD');
    });

    it('列表为空 → 返回空，不抛错', () => {
      expect(applyAllRead([], 'TS')).toEqual([]);
    });
  });

  describe('派生显示状态', () => {
    it('未读高亮由 readAt 判定：标已读后该行不再高亮', () => {
      const items = [row({ id: 1 }), row({ id: 2 })];
      const next = applyRowRead(items, 1, 'TS');
      // 模板 :class="{ unread: !n.readAt }" 依赖的就是这个判据
      expect(next[0].readAt).not.toBeNull();
    });

    it('全部已读按钮的禁用判据 = 列表内未读数为 0', () => {
      expect(markAllDisabled([row({ id: 1 })])).toBe(false);
      expect(markAllDisabled([row({ id: 1, readAt: 'TS' })])).toBe(true);
      expect(markAllDisabled([])).toBe(true);
    });

    it('【误禁用复现】一行被标已读后，若还有其它未读，按钮不得被禁用', () => {
      // 缺陷版只递减页面级 unread，行状态不同步会让该判据与真实未读脱节
      const items = applyRowRead([row({ id: 1 }), row({ id: 2 })], 1, 'TS');
      expect(markAllDisabled(items)).toBe(false);
      expect(hasUnread(items)).toBe(true);
    });
  });

  describe('resendVisible：「重发」按钮显隐', () => {
    it('可重发 + admin → 显示', () => {
      expect(resendVisible({ canResend: true }, true)).toBe(true);
    });

    it('不可重发（canResend=false）即使是 admin → 不显示', () => {
      expect(resendVisible({ canResend: false }, true)).toBe(false);
    });

    it('可重发但非 admin → 不显示（接口另有 @Roles，按钮不展示必然 403 的操作）', () => {
      expect(resendVisible({ canResend: true }, false)).toBe(false);
    });

    it('两者都不满足 → 不显示', () => {
      expect(resendVisible({ canResend: false }, false)).toBe(false);
    });
  });
});
