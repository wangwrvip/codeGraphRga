# Brainstorm Summary

- Change: code-browse-navigation
- Date: 2026-10-20
- 状态：已确认（用户选择「确认方案 A」）

## 确认的技术方案

- **范围**：文件浏览页 `BrowseView` 与项目详情页 `ProjectDetailView` 共享的左侧树一起改。
- **滚动**：`ProjectFileTree` 内部 `.tree-scroll` 包裹 `el-tree`（`max-height: 80vh; overflow-y: auto`），过滤框固定；详情页 `.tree-box` 移除 `max-height/overflow`。
- **定位**：组件暴露 `locate(path): Promise<TreeNode | null>`，清空过滤 → 逐级 `expand` 祖先（目录目标一并展开）→ `setCurrentKey` → `scrollIntoView` → 返回节点数据；失败安静返回 `null`。
- **树内点击**：`:expand-on-click-node="false"`；文件行 push 文件路由，目录行 push 同一 `/browse` 路由的目录 path（两页一致）；展开箭头仍只展开/收起。
- **分流**：`openFromRoute` 按 `locate` 返回的 `leaf` 分流文件视图/目录视图；`locate` 返回 null 时以 `/file` → 404 → `/tree` 兜底。
- **目录视图**：显式 `GET /tree?path=`（方案 A），目录在前、文件带大小；点击条目继续下钻/打开文件；不请求 `/file`、不显示 History、空目录空态；递增 `seq` 丢弃过期响应。
- **面包屑**：`split('/')` 生成段与累积前缀；非末段 `router.push` 到目录视图；末段点击只定位当前路径；根级文件单段。

## 关键取舍与风险

- 目录列表多一次 `/tree` 请求，换取与 el-tree 内部结构解耦（否决复用 `childNodes` 的方案 B）。
- 逐级 `expand` 异步时序 → 等待回调 + 有限重试，失败不影响文件/目录视图。
- 定位清空过滤会丢失用户过滤词，仅在路由切换或主动点击路径时发生。
- 详情页树高由 72vh 变为 80vh，视觉差异可忽略。

## 测试策略

- 更新 `apps/web/src/views/project-browse-wiring.spec.ts` 源码接线断言（替换整串路径断言，新增内滚/locate/面包屑/目录视图断言）。
- `pnpm test:unit` + `pnpm --filter @kb/web build`（vue-tsc）。
- dev 实测：长树内滚、文件 URL 定位、目录 URL 列表、面包屑跳转、树内目录行跳转、详情页单层滚动。

## Spec Patch

回写 `openspec/changes/code-browse-navigation/specs/code-browse/spec.md`：

1. 「目录浏览视图」新增场景：树内点击目录行 → 进入该目录视图；点击展开箭头只展开/收起，不改变右侧内容（两页一致）。
2. 「打开路径后树自动定位」新增场景：目标路径是目录时，树展开该目录以显示直接子项并高亮该目录。
