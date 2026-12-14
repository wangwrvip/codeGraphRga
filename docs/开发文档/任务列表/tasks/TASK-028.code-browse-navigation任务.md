# TASK-028 code-browse-navigation

> 本页是历史归档的登记页；完整原文见 `../res/TASK-028/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-028 |
| 日期 | 2026-10-21 |
| 状态 | 已完成（已归档） |
| 模块 | web |
| 来源 | `openspec/changes/archive/2026-10-21-code-browse-navigation` |
| 证据 | `任务列表/res/TASK-028/` |

## 概要

代码浏览页（`/browse/<product>/<project>/<path>`，实际页面如 `http://192.168.50.33:8080/browse/router/fg100/src/router/config-F3X26Q-ECCEL-OEM-VPN-FF74400000065A4F`）左侧文件树目前没有独立滚动区域：展开多级目录后整页被拉得很长，右侧内容被推到视口外。打开文件后左侧树不会展开祖先、不会高亮当前文件；`file-head` 里的路径是一整串纯文本，用户无法从路径跳回目录或定位树中层级。GitHub blob 页的「左侧独立滚动树 + 顶部可点面包屑（目录段进入目录视图）」是用户明确给出的交互参考。

## 范围

- 共享组件 `ProjectFileTree` 内部负责滚动：过滤框固定，树体限高（80vh）自滚；项目详情页移除 `.tree-box` 的 `max-height/overflow`，避免双重滚动条。两页行为一致。
- `ProjectFileTree` 增加定位能力 `locate(path)`：按 `/` 逐级懒加载并展开祖先目录 → 高亮目标节点 → 滚动到可视区，并返回目标节点（含 `leaf` 标识，供页面区分文件/目录）。浏览页在路由路径变化时自动调用。
- 浏览页支持**目录浏览视图**：当路由 path 指向目录时，右侧不再请求文件内容，而是复用 `GET /projects/:id/tree?path=` 渲染目录列表（目录在前、文件在后，带图标与大小）；点击条目继续浏览（目录 → 更深目录，文件 → 文件视图）。
- `file-head` 的路径按 `/` 分段渲染为面包屑：目录段点击后**跳转**到该目录的浏览视图（`router.push` 同一 `/browse/...` 路由、path 改为目录）并定位左侧树；文件段点击定位当前文件；根级文件只有文件名一段。
- 同步更新接线测试 `project-browse-wiring.spec.ts`：替换「file-head 必须整串插值 `<b>{{ routePath() }}</b>`」的既有断言，并新增滚动容器、定位 API、面包屑跳转、目录视图的接线断言。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
