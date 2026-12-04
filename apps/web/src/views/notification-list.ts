/**
 * 通知中心列表的**纯逻辑**（可测的部分从 SFC 里搬出来）。
 *
 * 为什么不放在 `.vue` 里：本仓的 `.vue` 组件不做单测（`build-test` 口径见 `build-script.spec.ts`：
 * 无 jsdom / @vue/test-utils，`vitest.config.ts` 是 `environment: 'node'`，构建期 `vue-tsc`
 * 是组件类型唯一的自动化防线）。而「标已读之后本地列表怎么变」这件事**必须有真实断言**——
 * 它对应一次由真实用户操作可触发的缺陷（见 `applyRowRead` 的注释）。
 *
 * 这个模块只做「给定当前列表 → 返回新列表」的纯变换，不碰网络、不碰 Vue 响应式：
 * SFC 负责发请求，拿到成功后再调用这里换掉列表引用（换引用才触发重渲染）。
 */

/** 列表一行（与 `api.ts` 的 `NotificationView` 同形；此处独立声明以免纯函数模块依赖 axios 实例） */
export interface NotificationRowView {
  id: number;
  title: string;
  body: string;
  link: string | null;
  level: 'info' | 'alert';
  readAt: string | null;
  createdAt: string;
  projectId: number | null;
  canResend: boolean;
}

/** 未读数：**从行状态派生**，不再单独维护一个可能与行脱节的计数器 */
export function countUnread(items: readonly NotificationRowView[]): number {
  return items.filter((n) => n.readAt === null).length;
}

export function hasUnread(items: readonly NotificationRowView[]): boolean {
  return countUnread(items) > 0;
}

/** 「全部已读」按钮：列表内没有未读就禁用（判据与行状态同源，不会在服务端仍有未读时被误禁用） */
export function markAllDisabled(items: readonly NotificationRowView[]): boolean {
  return !hasUnread(items);
}

/**
 * 某行是否显示「重发」按钮：**行可重发**（服务端 `canResend`）且当前用户是 admin。
 *
 * 两个条件缺一不可：`canResend` 由服务端推导（结构化载荷或旧正文可解析），角色由 `/auth/me` 决定；
 * 服务端接口另有 `@Roles('admin')`，这里的角色判断只是避免给非 admin 展示一个必然 403 的按钮。
 * 做成纯函数是为了让「显隐判据」有真实断言（`.vue` 在本仓不做单测）。
 */
export function resendVisible(row: Pick<NotificationRowView, 'canResend'>, isAdmin: boolean): boolean {
  return row.canResend === true && isAdmin === true;
}

/**
 * 标一条为已读。
 *
 * **两件事必须一起做**：把该行 `readAt` 写成时间戳 + 让未读数少 1。这正是缺陷的修复点——
 * 旧实现（`open()` 的成功回调）只递减了页面级的 `unread` 计数，**从不写回该行的 `readAt`**，
 * 而 `n` 恰恰是 `page.items` 的元素、模板的未读判据也是 `!n.readAt` ⇒ 守卫 `if (!n.readAt)`
 * 永远为真 ⇒ 用户每点一次同一行就再减 1，未读高亮永不清除、「全部已读」被误禁用。
 * 合并成一个函数后，「只做其一」不再可表达；未读数也改为**从行派生**而非独立计数器，
 * 二者再无脱节余地。
 *
 * 返回**新数组**（Vue 靠换引用来触发重渲染；就地改 `readAt` 不会让 `:class` 更新）。
 * 无需变更时（已读 / id 不在本页）**返回同一引用**，避免无谓的整列表重渲染。
 *
 * `at` 由调用方传入（ISO 字符串）：纯函数不读时钟，测试才能钉住「首次阅读时间不被重写」。
 */
export function applyRowRead(
  items: readonly NotificationRowView[],
  id: number,
  at: string,
): NotificationRowView[] {
  const i = items.findIndex((n) => n.id === id);
  // 已读（含 id 不在本页时的 i === -1）：原样返回——重复点击不再递减，首次阅读时间不被重写
  if (i < 0 || items[i].readAt !== null) return items as NotificationRowView[];
  return items.map((n, idx) => (idx === i ? { ...n, readAt: at } : n));
}

/**
 * 全部标为已读（服务端 `read-all` 成功后同步本地）。
 *
 * 已是已读的行**保留其原 `readAt`**：服务端 `read-all` 也只改 `read_at IS NULL` 的行，
 * 本地若一律覆盖成 `now()` 就会与服务端的首次阅读时间不一致。
 */
export function applyAllRead(
  items: readonly NotificationRowView[],
  at: string,
): NotificationRowView[] {
  if (!items.some((n) => n.readAt === null)) return items as NotificationRowView[];
  return items.map((n) => (n.readAt === null ? { ...n, readAt: at } : n));
}
