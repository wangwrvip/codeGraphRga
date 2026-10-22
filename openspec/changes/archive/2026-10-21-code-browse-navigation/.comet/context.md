# Comet Design Handoff

- Change: code-browse-navigation
- Phase: design
- Mode: compact
- Context hash: 57fed9ce17d9057053a1cc74a072c6e0a38ed5366f74b6248942e1863c21110d

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/code-browse-navigation/proposal.md

- Source: openspec/changes/code-browse-navigation/proposal.md
- Lines: 1-31
- SHA256: 3bf5be0f9fd656899b57bd4d907be5087671a8cd2f747afda1677ad756027cc5

```md
## Why

代码浏览页（`/browse/<product>/<project>/<path>`，实际页面如 `http://192.168.50.33:8080/browse/router/fg100/src/router/config-F3X26Q-ECCEL-OEM-VPN-FF74400000065A4F`）左侧文件树目前没有独立滚动区域：展开多级目录后整页被拉得很长，右侧内容被推到视口外。打开文件后左侧树不会展开祖先、不会高亮当前文件；`file-head` 里的路径是一整串纯文本，用户无法从路径跳回目录或定位树中层级。GitHub blob 页的「左侧独立滚动树 + 顶部可点面包屑（目录段进入目录视图）」是用户明确给出的交互参考。

## What Changes

改动覆盖**文件浏览页 `BrowseView` 与项目详情页 `ProjectDetailView`** 的左侧文件树（两者共用 `ProjectFileTree`）；浏览页另外增加目录浏览视图。

- 共享组件 `ProjectFileTree` 内部负责滚动：过滤框固定，树体限高（80vh）自滚；项目详情页移除 `.tree-box` 的 `max-height/overflow`，避免双重滚动条。两页行为一致。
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

```

## openspec/changes/code-browse-navigation/design.md

- Source: openspec/changes/code-browse-navigation/design.md
- Lines: 1-87
- SHA256: 979e077211d949606483443687d35ade189f5bcba01d7132e53ba1bb722af8b4

[TRUNCATED]

```md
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

```

Full source: openspec/changes/code-browse-navigation/design.md

## openspec/changes/code-browse-navigation/tasks.md

- Source: openspec/changes/code-browse-navigation/tasks.md
- Lines: 1-33
- SHA256: 0b4e3015341d408d16dce40193bdb8f8615ec13985ca67acdcc026271a7eeccb

```md
## 1. 共享树滚动统一

- [ ] 1.1 `ProjectFileTree.vue` 增加 `.tree-scroll` 包裹 `el-tree`，设置 `max-height: 80vh; overflow-y: auto;`，过滤框留在滚动区外
- [ ] 1.2 `ProjectDetailView.vue` 的 `.tree-box` 移除 `max-height` 与 `overflow`（保留边框/内边距/圆角），确认详情页只有组件内一层滚动
- [ ] 1.3 确认 `BrowseView.vue` 的 `.tree-col` 不再需要页面层滚动，展开长目录时页面高度不变

## 2. 文件树定位能力

- [ ] 2.1 `ProjectFileTree.vue` 新增 `locate(path): Promise<TreeNode | null>`：先清空 `filterKw`，按 `/` 逐级取节点，未加载时 `expand(callback)` 等待懒加载
- [ ] 2.2 祖先全部展开后 `setCurrentKey(path)`，目标节点 `scrollIntoView({ block: 'nearest' })`；根层未就绪时有限重试，失败返回 `null` 且不抛异常
- [ ] 2.3 `defineExpose({ locate })`，导出 `TreeNode` 类型；未调用 `locate` 时组件行为不变
- [ ] 2.4 `BrowseView.vue` 为树组件加 `ref`，路由 path 变化时调用 `locate(当前路径)`

## 3. 目录浏览视图

- [ ] 3.1 `BrowseView.vue` 的 `openFromRoute` 改为按 `locate` 返回节点分流：`leaf` 走文件视图，目录走目录视图；`locate` 返回 `null` 时回退 `/file` → 404 再试 `/tree`
- [ ] 3.2 目录视图调用 `GET /projects/:id/tree?path=`，渲染目录在前、文件在后（带 `TreeIcon` 与文件大小）
- [ ] 3.3 目录条目点击：子目录 `router.push` 到更深 path，文件 `router.push` 到文件 path；目录视图不请求 `/file`
- [ ] 3.4 目录视图不渲染 History 按钮；空目录展示「目录为空」；加载失败给出告警；路由切换用递增 `seq` 丢弃过期响应

## 4. 文件头路径面包屑

- [ ] 4.1 `BrowseView.vue` 新增路径分段计算（`routePath().split('/').filter(Boolean)`），每段维护累积前缀
- [ ] 4.2 `file-head` 按段渲染：目录段可点击并 `router.push` 到该目录的 `/browse` 路径；最后一段点击只定位当前节点
- [ ] 4.3 根级文件只有文件名一段，不渲染空目录链接；面包屑样式与 sticky 文件头、History 按钮布局兼容

## 5. 测试与验证

- [ ] 5.1 更新 `apps/web/src/views/project-browse-wiring.spec.ts`：删除「file-head 整串 `<b>{{ routePath() }}</b>`」断言，改为分段渲染断言
- [ ] 5.2 新增接线断言：`.tree-scroll` 含 `max-height` + `overflow-y: auto`；详情页 `.tree-box` 不再含 `max-height`；`ProjectFileTree` 含 `defineExpose` 与 `locate`；面包屑含 `split('/')` 与目录段路由跳转；目录视图调用 `/tree` 且不调用 `/file`；`BrowseView` 仍无 `function loadNode` / `function onNodeClick`
- [ ] 5.3 运行 `pnpm test:unit`，确认接线测试全绿
- [ ] 5.4 运行 `pnpm --filter @kb/web build`（含 `vue-tsc --noEmit`），确认模板类型检查通过
- [ ] 5.5 启动 dev 服务实测：长目录树只在树内滚动；直接访问文件 URL 树自动展开并高亮；直接访问目录 URL 渲染目录列表；点击面包屑 `src` / `router` 跳转目录视图并定位树；项目详情页只有一层滚动条

```

## openspec/changes/code-browse-navigation/specs/code-browse/spec.md

- Source: openspec/changes/code-browse-navigation/specs/code-browse/spec.md
- Lines: 1-107
- SHA256: 54c5ec09dbc42a6dcc37f9b10d42028bddcebfacfca0a3ed4cb04bf67d921076

[TRUNCATED]

```md
## ADDED Requirements

### Requirement: 文件树独立滚动

`ProjectFileTree` 渲染的左侧文件树 SHALL 在组件内部拥有独立的限高滚动区域：过滤框保持固定，树体超出高度时由树体自身滚动。文件浏览页与项目详情页 SHALL 均只保留这一层滚动，页面整体高度 MUST NOT 随目录展开而增长。

#### Scenario: 展开多级目录只滚动树

- **WHEN** 用户在左侧树中连续展开多级目录，节点总高度超过容器限高
- **THEN** 树体出现纵向滚动条，过滤框与页面其它区域位置不变

#### Scenario: 两页各自只有一层滚动

- **WHEN** 用户分别在文件浏览页和项目详情页展开目录并滚动
- **THEN** 每页的树只有一层滚动容器，不出现嵌套滚动条；页面与右侧内容不随树滚动

#### Scenario: 滚轮作用于树内部

- **WHEN** 鼠标位于左侧树容器上并滚动滚轮
- **THEN** 只有树内容滚动，页面与右侧文件内容不随之滚动

### Requirement: 打开路径后树自动定位

当浏览页路由指向文件或目录时，文件树 SHALL 逐级加载并展开其祖先目录，将目标节点高亮并滚动至树容器可视区，并返回该节点的类型（文件/目录）。定位 SHALL 由显式触发（路由变化或路径链接点击）驱动；项目详情页复用同一组件但未触发定位时，行为 MUST 保持现状。

#### Scenario: 直接访问文件 URL

- **WHEN** 用户直接访问 `/browse/<product>/<project>/src/router/config-f3x26tb-gw-second-tf-ftpd`
- **THEN** 左侧树逐级展开 `src`、`router`，并高亮、滚动到 `config-f3x26tb-gw-second-tf-ftpd` 节点

#### Scenario: 直接访问目录 URL

- **WHEN** 用户直接访问 `/browse/<product>/<project>/src/router`
- **THEN** 左侧树展开并高亮 `src/router` 目录，右侧渲染该目录的浏览视图

#### Scenario: 目录目标展开以显示子项

- **WHEN** 定位的目标路径是目录
- **THEN** 左侧树展开该目录并高亮，树中可见其直接子目录与文件

#### Scenario: 树内切换文件后重新定位

- **WHEN** 用户点击树中另一个文件，路由随之变化
- **THEN** 树展开新文件的祖先目录，高亮并滚动到新文件节点

#### Scenario: 过滤关键字遮挡目标节点

- **WHEN** 过滤框中存在关键字，导致目标节点在树中被隐藏
- **THEN** 定位前清空过滤条件，使目标节点可见后再展开、高亮并滚动到该节点

#### Scenario: 定位失败不影响浏览

- **WHEN** 目标路径在树中不存在，或某一级目录加载失败
- **THEN** 定位过程安静结束，不抛出未捕获异常；右侧照常展示文件或目录视图，或展示既有错误提示

### Requirement: 文件头路径分段链接

文件头（`file-head`）展示的当前路径 SHALL 按 `/` 分段渲染。每个目录段 SHALL 渲染为可点击链接：点击后 SHALL 跳转到该目录的浏览视图（更新 URL 中的 path 为目录路径），同时左侧树展开并定位到该目录。最后一段为文件时 SHALL 可点击并定位当前文件；最后一段为目录时点击只定位该目录。根级文件只有文件名一段，MUST NOT 渲染空目录链接。

#### Scenario: 多级路径逐段可点

- **WHEN** 当前文件路径为 `src/router/config-f3x26tb-gw-second-tf-ftpd`
- **THEN** 文件头依次展示 `src`、`router`、`config-f3x26tb-gw-second-tf-ftpd`，其中 `src` 与 `router` 为可点击链接

#### Scenario: 点击目录段跳转目录视图

- **WHEN** 用户点击文件头中的 `router` 链接
- **THEN** URL 中的 path 变为 `src/router`，右侧渲染该目录的浏览视图，左侧树展开并高亮 `src/router`

#### Scenario: 根级文件不产生空链接

- **WHEN** 当前文件是根目录下的 `README.md`
- **THEN** 文件头只展示一个文件名段，不出现空目录段或空链接

### Requirement: 目录浏览视图

当浏览页路由的 path 指向目录时，右侧 SHALL 渲染目录浏览视图：展示该目录的直接子目录与文件（目录在前、按名排序，文件附带大小），MUST NOT 请求文件内容接口。点击子目录 SHALL 进入更深一层的目录视图，点击文件 SHALL 进入文件视图。空目录 SHALL 展示明确的空状态；目录视图 MUST NOT 展示针对文件内容的 History 按钮。

#### Scenario: 目录视图列出子项


```

Full source: openspec/changes/code-browse-navigation/specs/code-browse/spec.md
