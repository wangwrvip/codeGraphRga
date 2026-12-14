## 1. 共享树滚动统一

- [x] 1.1 `ProjectFileTree.vue` 增加 `.tree-scroll` 包裹 `el-tree`，设置 `max-height: 80vh; overflow-y: auto;`，过滤框留在滚动区外 <!-- comet-task:e4429265-0295-433e-a7a6-19dd31ce69e5 -->
- [x] 1.2 `ProjectDetailView.vue` 的 `.tree-box` 移除 `max-height` 与 `overflow`（保留边框/内边距/圆角），确认详情页只有组件内一层滚动 <!-- comet-task:7687ee28-5dfc-4740-b5cf-4f05b110dd46 -->
- [x] 1.3 确认 `BrowseView.vue` 的 `.tree-col` 不再需要页面层滚动，展开长目录时页面高度不变 <!-- comet-task:3752563c-74b0-47fa-81d3-3bcd7a182975 -->

## 2. 文件树定位能力

- [x] 2.1 `ProjectFileTree.vue` 新增 `locate(path): Promise<TreeNode | null>`：先清空 `filterKw`，按 `/` 逐级取节点，未加载时 `expand(callback)` 等待懒加载 <!-- comet-task:00479346-d18b-474a-98a8-177bd642b6bd -->
- [x] 2.2 祖先全部展开后 `setCurrentKey(path)`，目标节点 `scrollIntoView({ block: 'nearest' })`；根层未就绪时有限重试，失败返回 `null` 且不抛异常 <!-- comet-task:6b420573-9191-4b03-9654-dc669fd8ed45 -->
- [x] 2.3 `defineExpose({ locate })`，导出 `TreeNode` 类型；未调用 `locate` 时组件行为不变 <!-- comet-task:9e4ad71f-d675-4b14-8dc9-ae6c3675c21a -->
- [x] 2.4 `BrowseView.vue` 为树组件加 `ref`，路由 path 变化时调用 `locate(当前路径)` <!-- comet-task:2227a8eb-01dc-4292-99e1-38835d33927a -->

## 3. 目录浏览视图

- [x] 3.1 `BrowseView.vue` 的 `openFromRoute` 改为按 `locate` 返回节点分流：`leaf` 走文件视图，目录走目录视图；`locate` 返回 `null` 时回退 `/file` → 404 再试 `/tree` <!-- comet-task:9253a47b-fdad-4e16-bd43-21728373839d -->
- [x] 3.2 目录视图调用 `GET /projects/:id/tree?path=`，渲染目录在前、文件在后（带 `TreeIcon` 与文件大小） <!-- comet-task:d17eec7b-135c-4b20-bc63-dcaf4e677ccc -->
- [x] 3.3 目录条目点击：子目录 `router.push` 到更深 path，文件 `router.push` 到文件 path；目录视图不请求 `/file` <!-- comet-task:cf67ac11-b35f-4987-a761-236cfdf17b64 -->
- [x] 3.4 目录视图不渲染 History 按钮；空目录展示「目录为空」；加载失败给出告警；路由切换用递增 `seq` 丢弃过期响应 <!-- comet-task:eda1c93b-eeb8-4562-9067-47c0419578df -->

## 4. 文件头路径面包屑

- [x] 4.1 `BrowseView.vue` 新增路径分段计算（`routePath().split('/').filter(Boolean)`），每段维护累积前缀 <!-- comet-task:0e5691a2-c632-44ba-9382-69d191950970 -->
- [x] 4.2 `file-head` 按段渲染：目录段可点击并 `router.push` 到该目录的 `/browse` 路径；最后一段点击只定位当前节点 <!-- comet-task:c8bbc772-b711-4b2e-84cd-d13aa23b45a3 -->
- [x] 4.3 根级文件只有文件名一段，不渲染空目录链接；面包屑样式与 sticky 文件头、History 按钮布局兼容 <!-- comet-task:8435a139-b44e-4491-849a-e472ec6319d2 -->

## 5. 测试与验证

- [x] 5.1 更新 `apps/web/src/views/project-browse-wiring.spec.ts`：删除「file-head 整串 `<b>{{ routePath() }}</b>`」断言，改为分段渲染断言 <!-- comet-task:8e08a97a-5f0f-423e-944e-e280c8410bfd -->
- [x] 5.2 新增接线断言：`.tree-scroll` 含 `max-height` + `overflow-y: auto`；详情页 `.tree-box` 不再含 `max-height`；`ProjectFileTree` 含 `defineExpose` 与 `locate`；面包屑含 `split('/')` 与目录段路由跳转；目录视图调用 `/tree` 且不调用 `/file`；`BrowseView` 仍无 `function loadNode` / `function onNodeClick` <!-- comet-task:1a5f02f6-bcde-48a2-aa43-c8caf2b32a19 -->
- [x] 5.3 运行 `pnpm test:unit`，确认接线测试全绿 <!-- comet-task:8494ba7d-de48-4e6d-a862-3a709d24d0cb -->
- [x] 5.4 运行 `pnpm --filter @kb/web build`（含 `vue-tsc --noEmit`），确认模板类型检查通过 <!-- comet-task:82f7de07-17e4-477c-b7ec-7f4a9dca94e5 -->
- [x] 5.5 启动 dev 服务实测：长目录树只在树内滚动；直接访问文件 URL 树自动展开并高亮；直接访问目录 URL 渲染目录列表；点击面包屑 `src` / `router` 跳转目录视图并定位树；项目详情页只有一层滚动条 <!-- comet-task:986fa475-285e-4c49-adfa-608dcf162b5c -->
