# Design: web-project-entry-404

## 实现说明（轻量，无方案对比）

**① 详情入口（ProjectListView.vue）**

操作列从整列 `v-if="isAdmin"` 改为列内按钮分级：列本身对全员渲染；「导入」「同步」两按钮 `v-if="isAdmin"`；「详情」按钮无条件渲染。行点击目标不变（`/projects/:id`）。

**② 统一「项目不存在」空态（新建共享小组件）**

新增 `apps/web/src/components/ProjectNotFound.vue`：`el-empty`（或 `el-result`）+ 文案「项目不存在」+ 返回项目列表链接（`/`）。四个视图在项目解析失败时渲染它，替代空白页：

- `ProjectDetailView`：`refresh()` 里 `GET /projects/:id` 的 404 捕获后置 `notFound` 态（区分于网络错误）；模板在该态渲染组件。既有 5s 轮询在 notFound 态停跳。
- `HistoryView` / `BrowseView` / `CommitDiffView`：`/projects` 过滤清单 `find` 不到（slug 对不上或不在名单）→ 置 notFound 态渲染组件，不再渲染半空布局。

**文案口径**：统一「项目不存在」，与 REST 守卫 404 同形（`HttpException('项目不存在',404)`）——不在前端区分「真不存在」与「无权访问」，延续防枚举纪律。

**测试**：web 现有 vitest（routes.spec.ts 等组件/纯函数 spec 先例）。详情入口逻辑若可测（分组+列渲染）补最小 spec；404 态以构建 + 手动走查验收为主（视图层薄逻辑）。
