## Context

目标页面是文件浏览页 `BrowseView.vue`，即 `http://192.168.50.33:8080/browse/router/fg100/src/router/config-F3X26Q-ECCEL-OEM-VPN-FF74400000065A4F` 这类 URL（`/browse/:productSlug/:projectSlug/:path`）。项目详情页 `ProjectDetailView.vue` 复用同一个 `ProjectFileTree`，两页的树滚动行为一并在本次统一。

浏览页 `BrowseView.vue` 当前布局：

```
.layout (flex, align-items: flex-start)
├── .tree-col (320px, kb-card)        ← 无 max-height / overflow：目录一展开整页变长
│   └── <ProjectFileTree>             ← 懒加载 el-tree，无定位 API
└── .pane (flex:1, max-height:80vh, overflow-y:auto)
    ├── .file-head (sticky)           ← 路径是整串 <b>{{ routePath() }}</b>
    └── .code
```

详情页 `.tree-box` 已有 `max-height: 72vh; overflow: auto`。文件树是 Element Plus 懒加载 `el-tree`（`:load="loadNode"`、`node-key="path"`、`highlight-current`、`filter-node-method`），未展开的深层节点在 DOM 与 store 中都不存在。后端 `GET /projects/:id/tree?path=` 只列一层（目录在前、文件带 size）；对文件路径返回 404（`ENOTDIR`），天然可用于区分文件与目录。

## Goals / Non-Goals

**Goals:**

- 两页共享树在组件内部独立滚动，页面高度不随目录展开增长，且只有一层滚动条。
- 打开/切换文件或目录后，树自动逐级展开祖先、高亮并滚动到目标节点。
- `file-head` 路径按 `/` 分段：目录段点击跳到该目录的浏览视图并定位树；文件段点击定位当前文件。
- 新增目录浏览视图：目录路径下右侧列出子目录与文件，可继续下钻或打开文件。

**Non-Goals:**

- 不修改后端 `/projects/:id/tree`、`/projects/:id/file` 契约。
- 不为目录单独新增路由：沿用 `/browse/:productSlug/:projectSlug/:path(.*)?`，path 既可以是文件也可以是目录。
- 不做全量树加载、服务端搜索、虚拟滚动或分页。
- 不做根路径（无 path）的默认目录列表，保持现有「左侧选择文件」空态。

## Decisions

### 决策 1：滚动容器放进共享组件，两页统一

- `ProjectFileTree` 模板增加 `.tree-scroll` 包裹 `el-tree`：`max-height: 80vh; overflow-y: auto;`，过滤框放在滚动区外保持固定。
- `ProjectDetailView` 的 `.tree-box` 去掉 `max-height/overflow`（保留边框、内边距、圆角）；`BrowseView` 的 `.tree-col` 不加滚动。两页都只剩组件内这一层滚动。
- 备选：只在浏览页 `.tree-col` 加滚动。否决原因：用户确认详情页也要统一改造，且页面层方案会让两页行为分叉。

### 决策 2：`locate(path)` 由组件提供，并返回节点类型

- 组件内新增 `locate(path: string): Promise<TreeNode | null>`：清空 `filterKw` → 按 `/` 切段，逐级 `getNode(prefix)`，未加载时调用 `expand(callback)` 等待懒加载完成 → 全部祖先展开后 `setCurrentKey(path)` → 目标节点 `$el.scrollIntoView({ block: 'nearest' })` → 返回节点数据（含 `leaf`）。
- 根层首次加载是异步的：目标节点尚未出现时做有限次数（如 10 次 `nextTick`/短延迟）重试；仍取不到返回 `null`，不抛异常。
- `defineExpose({ locate })`；页面通过 `ref` 调用。详情页不调用，行为不变。

### 决策 3：浏览页按节点类型分流文件视图与目录视图

- `openPath()`：`await locate(path)` → 返回节点为 `leaf` 走文件视图（现有 `loadFile`）；非 `leaf` 走目录视图。
- `locate` 返回 `null` 时回退：先按文件视图请求 `/file`；若 404 再按目录视图请求 `/tree`（保持极端情况下直接访问仍可用）。
- 目录视图请求 `GET /tree?path=<dir>`，渲染目录在前、文件在后（带 size）的列表；点击目录 `router.push` 到更深 path，点击文件 `router.push` 到文件 path。
- 目录视图与文件视图共用同一个 `.pane`；目录视图不渲染 History 按钮，空目录渲染 `el-empty`，加载失败复用 `.file-head` 之外的告警样式。
- 路由切换用递增 `seq` 丢弃过期响应（与 `CommitDiffView` 的 `loadSeq` 同款防竞态）。

### 决策 4：面包屑在页面层计算，目录段走路由

- `pathSegments()`：`routePath().split('/').filter(Boolean)`，每段维护累积前缀（`src`、`src/router`）。
- 目录段渲染为可点击链接：点击 `router.push({ path: '/browse/<product>/<project>/<prefix>' })`，路由变化后由 `openPath()` 统一加载目录视图并定位树。
- 最后一段：当前路径是文件时点击只调用 `locate(routePath())`（不改路由）；当前路径是目录时同理只定位。
- 根级文件只有一段，无目录链接；段间显示 `/` 分隔符。
- 备选：目录段点击只定位树。用户明确选择「定位并跳转目录」，故改为路由跳转。

### 决策 5：定位前清空过滤

过滤通过 `filter-node-method` 隐藏未命中节点（`display: none`），隐藏节点无法高亮/滚动到可视区。`locate` 入口统一先清空 `filterKw`。

### 决策 6：测试沿用源码接线断言

本仓 `.vue` 无渲染单测，`project-browse-wiring.spec.ts` 对源码文本断言。更新范围：

- 删除/替换「file-head 必须整串 `<b>{{ routePath() }}</b>`」断言。
- 新增：组件 `.tree-scroll` 的 `max-height` + `overflow-y: auto`；详情页 `.tree-box` 不再有 `max-height`；`defineExpose` 与 `locate`；面包屑 `split('/')`、目录段路由跳转；目录视图调用 `/tree` 且不调用 `/file`；`BrowseView` 仍无 `function loadNode` / `function onNodeClick`。
- 保留现有 `.pane` 80vh、`.file-head` sticky 断言。

## Risks / Trade-offs

- [逐级 expand 的回调时序不稳，可能定位失败] → 每级等待 `expand` 回调；限次重试；失败安静返回，文件/目录视图仍可用。
- [目录判定依赖树加载成功] → `locate` 返回 `null` 时以 `/file` → `/tree` 的 404 探测兜底。
- [深层路径触发多次 `/tree` 请求] → 与用户手动逐级展开同源，路径段数通常个位数；目录视图额外一次请求，可接受。
- [详情页去掉外层滚动后高度由组件决定] → 组件 80vh（原 72vh），视觉差异可忽略；验证阶段实测两页只有一层滚动条。
- [清空过滤可能丢失用户输入] → 仅路由切换或用户主动点击路径时清空，属可预期交互。
- [既有接线测试断言失效] → 同一变更内同步更新并运行 `pnpm test:unit`、`pnpm --filter @kb/web build`。

## Open Questions

- 无阻塞性问题。目录视图的列表样式（图标、大小、排序）沿用后端返回顺序与 `TreeIcon`；实测后按视觉微调，不改本设计结构。
