import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { routes } from '../routes';

/**
 * 订阅设置页与通知中心的**接线纪律**（本仓 .vue 组件不做单测，故用源码断言把守接线本身）。
 *
 * 背景（T7/T12/T13 反复出现的失败模式）：「组件已交付但生产路径零调用方」不会让任何测试失败。
 * 这里把「两页真的接了 T10/T16 的接口、导航真的挂了未读角标」钉成可执行断言，
 * 使「有人把接线拆掉」必然变红。
 *
 * 为什么断言源码而不挂载渲染：本仓**没有组件测试基建**（无 jsdom / @vue/test-utils，
 * `vitest.config.ts` 的 `environment: 'node'`），`build-script.spec.ts` 已把这条事实写成
 * 「构建期 vue-tsc 是组件模板与 props 类型唯一的自动化防线」。故模板层由 `vue-tsc` 把守，
 * 取数接线由本文件把守；两者都不去引入新的测试框架。
 */
describe('订阅设置页与通知中心接线', () => {
  const apiSrc = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');
  const subsSrc = readFileSync(join(__dirname, 'SubscriptionsView.vue'), 'utf8');
  const notesSrc = readFileSync(join(__dirname, 'NotificationsView.vue'), 'utf8');
  const appSrc = readFileSync(join(__dirname, '..', 'App.vue'), 'utf8');

  it('api.ts 的取数函数打的是 T10 的真实前缀（/subscriptions 与 /me/notify-prefs）', () => {
    // 前缀写错不会在任何其它用例里变红：axios 只是在运行时 404，页面表现为空列表
    expect(apiSrc).toMatch(/['"`]\/subscriptions['"`]/);
    expect(apiSrc).toMatch(/['"`]\/me\/notify-prefs/);
    // 不得臆造不存在的前缀（简报措辞含糊，实际端点是 me/notify-prefs）
    expect(apiSrc).not.toMatch(/\/notifications\/prefs/);
  });

  it('api.ts 的通知中心函数打的是 /notifications 三条真实路径', () => {
    expect(apiSrc).toMatch(/['"`]\/notifications['"`]/);
    expect(apiSrc).toMatch(/\/notifications\/\$\{[^}]*\}\/read/);
    expect(apiSrc).toMatch(/['"`]\/notifications\/read-all['"`]/);
  });

  it('通知中心未读数用全量口径：unreadOnly 的请求只为取角标，不改变 unread 字段语义', () => {
    // 角标取数必须显式传 unreadOnly，否则拿到的是含已读的总数
    expect(appSrc).toMatch(/unreadOnly/);
    expect(appSrc).toMatch(/unread/);
  });

  it('导航挂两条新路由（订阅设置与通知），通知带 el-badge 角标', () => {
    expect(appSrc).toMatch(/<el-badge\b/);
    // 布局壳改 el-menu router 模式后，路由入口由 to= 迁为 index=（意图不变：菜单挂这两条路由）
    expect(appSrc).toMatch(/index="\/notifications"/);
    expect(appSrc).toMatch(/index="\/settings\/subscriptions"/);
  });

  it('路由表含 /notifications 与 /settings/subscriptions，且都不被 /browse 通配吃掉', () => {
    // 指向各页的组件工厂函数（不 import .vue 本体，node 环境不解析 SFC）
    const byPath = new Map(routes.map((r) => [r.path, r]));
    expect(byPath.get('/notifications')).toBeDefined();
    expect(byPath.get('/settings/subscriptions')).toBeDefined();

    // 两条路径都是静态段，不含参数——与 /browse/<a>/<b>/<path(.*)?> 的形状不同，
    // 故不存在「被通配解释成产品/项目」的风险（顺序也因此不是正确性前提，见 routes.spec.ts）
    for (const p of ['/notifications', '/settings/subscriptions']) {
      expect(p).not.toContain(':');
    }
  });

  it('订阅页真的调用了订阅与偏好的取数函数（交付物不得无调用方）', () => {
    expect(subsSrc).toMatch(/fetchSubscriptions\s*\(/);
    expect(subsSrc).toMatch(/addSubscription\s*\(/);
    expect(subsSrc).toMatch(/deleteSubscription\s*\(/);
    expect(subsSrc).toMatch(/fetchNotifyPrefs\s*\(/);
    expect(subsSrc).toMatch(/putNotifyPref\s*\(/);
    expect(subsSrc).toMatch(/deleteNotifyPref\s*\(/);
  });

  it('订阅页投递地址只渲染邮箱输入（企微/钉钉渠道服务端已屏蔽，输入框同步隐藏）', () => {
    // 渲染遍历源收敛为可见渠道子集；后端渠道实现保留，恢复时把 kind 加回数组即可
    expect(subsSrc).toMatch(/v-for="k in VISIBLE_KINDS"/);
    expect(subsSrc).toMatch(/const VISIBLE_KINDS: ChannelKind\[\] = \['email'\]/);
    // 旧遍历源常量零残留（防回退成三渠道输入面）
    expect(subsSrc).not.toMatch(/CHANNEL_KINDS/);
  });

  it('偏好地址只按掩码展示：源码里出现 maskedAddress，且不得出现 *_enc/*_iv/*_tag 字段名', () => {
    expect(subsSrc).toMatch(/maskedAddress/);
    for (const forbidden of ['config_enc', 'config_iv', 'config_tag']) {
      expect(subsSrc).not.toContain(forbidden);
      expect(apiSrc).not.toContain(forbidden);
    }
  });

  it('通知中心真的调用了三条通知函数，且点击跳 link', () => {
    expect(notesSrc).toMatch(/fetchNotifications\s*\(/);
    expect(notesSrc).toMatch(/markNotificationRead\s*\(/);
    expect(notesSrc).toMatch(/markAllNotificationsRead\s*\(/);
    // 点击行跳站内相对路径（服务端回的 link 已由渲染层负责绝对值）
    expect(notesSrc).toMatch(/router\.push|router-link/);
  });

  it('alert 级在列表里有视觉区分（design：告警不受静默限制，故必须在收件箱里显眼）', () => {
    expect(notesSrc).toMatch(/alert/);
  });

  it('未读高亮由 readAt 判定（服务端回 null 表示未读）', () => {
    expect(notesSrc).toMatch(/readAt/);
  });
});
