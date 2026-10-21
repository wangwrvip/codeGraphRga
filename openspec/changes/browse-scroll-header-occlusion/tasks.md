# 任务清单

## 0. 补充验收场景（delta spec）

- [x] 在 `openspec/changes/browse-scroll-header-occlusion/specs/code-browse/spec.md` 用 `MODIFIED Requirements` 重写「目录树与文件浏览」，新增场景「长内容滚动不被文件头遮挡」
- [x] 确认 Go/No-Go：不新增 capability、不改接口与路由（不触发 hotfix 升级判定）

## 1. 先写失败回归断言（RED）

- [x] 更新 `apps/web/src/views/project-browse-wiring.spec.ts`「文本展示面限高内滚」块：
  - `.pane` 断言改为 `display: flex; flex-direction: column;` + `overflow: hidden`，且**不得**再匹配 `overflow-y: auto`
  - 新增 `.pane-body` 断言：`overflow-y: auto`
  - `.file-head` 断言改为**不出现** `position: sticky`，且带 `flex: none`
  - 新增模板结构断言：`<div class="file-head"` 出现在 `<div class="pane-body"` 之前且两者是兄弟
- [x] 运行 `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`，确认**失败**，并记录失败输出作为 RED 证据（失败原因必须是新契约未满足，不是断言写错）

## 2. 改造 BrowseView.vue（GREEN）

- [x] 模板：`.file-head` 提到 `.pane` 直接子级（`v-if="showHead"`），新增 `.pane-body` 包裹 alert/skeleton/文件内容/目录列表/空态
- [x] 逻辑：新增 `showHead` 计算（`!fileErr && !loading && kind !== 'none'`）
- [x] 样式：`.pane` 改 flex column + `overflow: hidden`；`.file-head` 去掉 `position: sticky/top/background/z-index`，加 `flex: none` 与下边框；新增 `.pane-body { flex: 1; min-height: 0; overflow-y: auto }`
- [x] 重跑该 spec，确认**通过**

## 3. 回归与构建

- [x] `pnpm test:unit` 全量通过
- [x] `pnpm --filter @kb/web build` 退出码 0
- [x] 根因消除检查：全仓搜索确认 `BrowseView.vue` 中不再有 `.file-head` 的 `position: sticky`

## 4. 提交

- [x] `fix: 浏览页文件头移出滚动容器，内容不再被遮挡`（只提交上述 2 个文件）
