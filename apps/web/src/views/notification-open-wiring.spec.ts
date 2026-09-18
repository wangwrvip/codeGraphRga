import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 通知中心「标已读」接线的**接线纪律**（本仓 .vue 不做单测，故这一层用源码断言把守）。
 *
 * 分工：`notification-list.spec.ts` 用**真实断言**覆盖纯逻辑（applyRowRead 必须同时写回行状态与计数）；
 * 本文件只钉一件事——**SFC 真的调用了那个纯函数**，而不是自己重新写一遍「只递减计数」的内联版本。
 *
 * 为什么这一层必须单独钉（缺陷的原始形状）：
 * `open()` 的成功回调只递减页面级 `unread`、从不写回该行 `readAt`，而 `n` 就是 `page.items` 的元素、
 * 守卫与模板判据都是 `n.readAt` ⇒ 守卫恒真 ⇒ 用户每点一次同一行就再减 1。
 * 纯函数测试**抓不到**这个形态：函数本身可以完全正确，而 SFC 根本不调用它。
 * 反向验证（把 `.then(() => syncRowRead(n.id))` 换回内联递减）必须让本用例变红。
 */
describe('通知中心标已读接线', () => {
  const src = readFileSync(join(__dirname, 'NotificationsView.vue'), 'utf8');

  it('成功回调走 syncRowRead（而不是内联改 unread 计数）', () => {
    expect(src).toMatch(/\.then\(\(\)\s*=>\s*syncRowRead\(/);
  });

  it('本地同步用的是纯函数 applyRowRead + countUnread（行状态与计数同源）', () => {
    expect(src).toMatch(/import\s*\{[^}]*applyRowRead[^}]*\}\s*from\s*'\.\/notification-list'/);
    expect(src).toMatch(/applyRowRead\s*\(/);
    expect(src).toMatch(/countUnread\s*\(/);
  });

  it('不再存在「内联递减 page.unread」的写法（那正是缺陷的形状）', () => {
    // 缺陷版：page.value.unread = Math.max(0, page.value.unread - 1)
    expect(src).not.toMatch(/unread\s*=\s*Math\.max\(0,\s*page\.value\.unread\s*-\s*1\)/);
  });

  it('open() 保留「同一条已读就不再请求」的守卫（守卫判据仍是 readAt）', () => {
    // 守卫必须存在，且必须建立在行状态上——去掉它会让同一行被反复请求
    expect(src).toMatch(/function open\(n: NotificationView\): void \{[\s\S]*?if \(n\.readAt\) return;/);
  });

  it('未读数由 items 派生后回填 page 与角标（不是独立计数器）', () => {
    expect(src).toMatch(/unread:\s*countUnread\(items\)/);
    expect(src).toMatch(/badgeUnread\.value\s*=\s*page\.value\.unread/);
  });
});
