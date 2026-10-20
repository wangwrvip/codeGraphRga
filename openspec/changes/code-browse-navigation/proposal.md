## Why

代码浏览页（`/browse/<product>/<project>/<path>`，实际页面如 `http://192.168.50.33:8080/browse/router/fg100/src/router/config-F3X26Q-ECCEL-OEM-VPN-FF74400000065A4F`）左侧文件树目前没有独立滚动区域：展开多级目录后整页被拉得很长，右侧内容被推到视口外。打开文件后左侧树不会展开祖先、不会高亮当前文件；`file-head` 里的路径是一整串纯文本，用户无法从路径跳回目录或定位树中层级。GitHub blob 页的「左侧独立滚动树 + 顶部可点面包屑（目录段进入目录视图）」是用户明确给出的交互参考。

## What Changes

改动覆盖**文件浏览页 `BrowseView` 与项目详情页 `ProjectDetailView`** 的左侧文件树（两者共用 `ProjectFileTree`）；浏览页另外增加目录浏览视图。

- 共享组件 `ProjectFileTree` 内部负责滚动：过滤框固定，树体限高（70vh）自滚；项目详情页移除 `.tree-box` 的 `max-height/overflow`，避免双重滚动条。两页行为一致。
- `ProjectFileTree` 增加定位能力 `locate(path)`：按 `/` 逐级懒加载并展开祖先目录 → 高亮目标节点 → 滚动到可视区，并返回目标节点（含 `leaf` 标识，供页面区分文件/目录）。浏览页在路由路径变化时自动调用。
- 浏览页支持**目录浏览视图**：当路由 path 指向目录时，右侧不再请求文件内容，而是复用 `GET /projects/:id/tree?path=` 渲染目录列表（目录在前、文件在后，带图标与大小）；点击条目继续浏览（目录 → 更深目录，文件 → 文件视图）。
- `file-head` 的路径按 `/` 分段渲染为面包屑：目录段点击后**跳转**到该目录的浏览视图（`router.push` 同一 `/browse/...` 路由、path 改为目录）并定位左侧树；文件段点击定位当前文件；根级文件只有文件名一段。
- 同步更新接线测试 `project-browse-wiring.spec.ts`：替换「file-head 必须整串插值 `<b>{{ routePath() }}</b>`」的既有断言，并新增滚动容器、定位 API、面包屑跳转、目录视图的接线断言。

## Capabilities

### New Capabilities

（无：本次是既有代码浏览能力的交互增强。）

### Modified Capabilities

- `code-browse`: 目录树与文件浏览能力新增四条行为要求——两页共享树独立滚动、打开文件/目录路径后自动定位并高亮树节点、文件头路径分段可点击（目录段跳转目录视图、文件段定位）、目录路径的浏览视图。

## Impact

- `apps/web/src/views/BrowseView.vue`：面包屑、目录视图、定位联动、文件/目录分流取数。
- `apps/web/src/components/ProjectFileTree.vue`：内部滚动容器、`locate(path)` 并 `defineExpose`、返回节点类型。
- `apps/web/src/views/ProjectDetailView.vue`：移除 `.tree-box` 自身的 `max-height/overflow`，滚动改由组件承担。
- `apps/web/src/views/project-browse-wiring.spec.ts`：既有断言更新 + 新接线断言。
- 无 API、数据库、worker、MCP 变更；`/projects/:id/tree` 与 `/projects/:id/file` 契约不变（目录视图复用 tree 接口；文件路径调用 tree 会得到 404，天然区分）。
