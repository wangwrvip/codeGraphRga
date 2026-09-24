# Proposal: web-project-entry-404

## Why

group-project-access 上线白名单后，普通用户（role=user）的 web 端存在两处体验缺口（权限与数据安全已由服务端闭环，本变更纯前端体验）：

1. **项目详情无入口**：项目列表「操作」列整列 `v-if="isAdmin"`（ProjectListView.vue:13），而「详情」按钮也在该列内——普通用户看得到名单内项目行，却点不进详情页，只能靠直连 URL 绕入。
2. **直连无反馈**：越权/不存在项目直连 `/projects/:id`、`/history/:productSlug/:projectSlug`、`/browse/...`、`/diff/...` 时页面呈现空白或裸报错，没有明确的「项目不存在」反馈。

## What Changes

- apps/web `ProjectListView.vue`：操作列拆分——导入/同步按钮保持 admin-only，「详情」按钮对所有登录用户开放。
- apps/web 四个直连视图（ProjectDetailView / HistoryView / BrowseView / CommitDiffView）：项目解析失败（404 或名单过滤后 find 不到）时呈现统一的「项目不存在」空态（含返回项目列表链接），文案与服务端 404 同形口径一致（不区分「不存在」与「无权访问」）。

## 影响

- 范围：apps/web 仅前端；无 API、schema、权限模型变更。
- 非目标：菜单显隐/路由守卫（已就位）、产品分组名退化（T12 既知口径）、权限语义任何调整。
- 无 delta spec：不改变任何既有 capability 的验收场景（kb-project-access 的 UI Requirement 是白名单管理卡，本变更不触及）。
