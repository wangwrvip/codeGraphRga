# Tasks: web-project-entry-404

## 1. 详情入口放开

- [x] 1.1 ProjectListView 操作列拆分：列对全员渲染；导入/同步按钮 `v-if="isAdmin"`；详情按钮全员可见

## 2. 直连「项目不存在」反馈

- [x] 2.1 新建 ProjectNotFound 共享组件（文案「项目不存在」+ 返回项目列表）
- [x] 2.2 ProjectDetailView：`GET /projects/:id` 404 → notFound 态渲染组件，停 5s 轮询（网络错误仍走既有呈现）
- [x] 2.3 HistoryView / BrowseView / CommitDiffView：`/projects` 清单 find 不到 → notFound 态渲染组件，不渲染半空布局

## 3. 验证

- [x] 3.1 `pnpm --filter @kb/web build` 通过 + 相关 vitest spec 全绿
- [x] 3.2 手动走查：user 账号列表见「详情」并可进入授权项目详情；直连未授权/不存在项目的 4 类 URL 均得「项目不存在」反馈；admin 视图无回归
