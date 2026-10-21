---
change: code-browse-navigation
design-doc: docs/superpowers/specs/2026-10-20-code-browse-navigation-design.md
base-ref: 8d44ccb2dbe90c136a4a9c74749816b9cc66dd57
archived-with: 2026-10-21-code-browse-navigation
---

<!-- comet-task-authority: openspec/changes/code-browse-navigation/tasks.md -->

# 代码浏览导航优化实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 让文件浏览页与项目详情页共享的文件树在 70vh 内独立滚动，并让 `/browse` 路由同时支持文件视图与目录视图、自动定位、分段面包屑导航，全程不改后端接口。

**架构：** `ProjectFileTree.vue` 负责懒加载树、滚动容器与 `locate(path): Promise<TreeNode | null>` 定位能力；`BrowseView.vue` 在每次路由变化时先调用 `locate`，按返回节点的 `leaf` 分派到 `/file` 文件视图或显式 `/tree` 目录视图，并用 `loadSeq` 丢弃过期响应；`ProjectDetailView.vue` 只移除页面层滚动。`.vue` 不做渲染单测，行为接线由 `project-browse-wiring.spec.ts` 的源码断言把守。

**技术栈：** Vue 3.5（`<script setup lang="ts">`）、TypeScript、Element Plus 2.9（`el-tree` 懒加载）、vue-router 4、Vitest 2、vue-tsc。

**Spec：** `docs/superpowers/specs/2026-10-20-code-browse-navigation-design.md`

## 全局约束

- 只允许改动四个文件：`apps/web/src/components/ProjectFileTree.vue`、`apps/web/src/views/BrowseView.vue`、`apps/web/src/views/ProjectDetailView.vue`、`apps/web/src/views/project-browse-wiring.spec.ts`。
- 不改 `/projects/:id/tree`、`/projects/:id/file` 契约，不新增后端接口、路由、依赖、配置或数据库迁移。
- 不做全量树加载、虚拟滚动、分页、服务端搜索；无 path 的 `/browse/<product>/<project>` 保持「左侧选择文件」空态且不发请求。
- 大目录沿用「单次 `/tree` 返回一层、不分页」；路径含空格/中文不手工编码，树节点 `path` 保持原始名称，由 vue-router 在 `push` 时编码。
- 浏览器前进/后退继续复用 `watch(() => route.fullPath)` → `openFromRoute()`，定位必须幂等；未改动路由文件。
- 树滚动唯一口径：组件内 `.tree-scroll { max-height: 70vh; overflow-y: auto; }`，过滤框在滚动区外；页面层不得再产生第二层滚动。
- 树行点击行为：文件与目录都 `router.push` 到 `/browse/<product>/<project>/<path>`；展开箭头只展开/收起，依靠 `:expand-on-click-node="false"` 实现。
- `locate(path)` 必须返回 `Promise<TreeNode | null>`，任何失败都返回 `null`，不得抛异常。
- 同一 `/browse` 路由分流文件/目录；目录列表显式请求 `/tree`，不读取 `el-tree` 内部 `childNodes`。
- 目录段面包屑 `router.push` 跳目录视图；末段点击只调用 `treeRef?.locate(...)`，不改变路由。
- 所有异步取数使用递增 `loadSeq` 防竞态；过期响应直接丢弃。
- `loadFile(path)` 返回 `'ok' | 'missing' | 'error'`：只有 404（含后端 `ENOTDIR` 映射）算 `missing` 并允许目录兜底；403/413/415 等一律 `error`，不得误判成目录。
- 验证命令（每个任务收尾至少运行一次）：
  - 定向：`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`
  - 全量单测：`pnpm test:unit`
  - 模板类型 + 构建：`pnpm --filter @kb/web build`（内含 `vue-tsc --noEmit`）

## 文件结构

| 文件 | 职责 | 本计划中的变化 |
| --- | --- | --- |
| `apps/web/src/components/ProjectFileTree.vue` | 两页共享的懒加载文件树 | 增加 `.tree-scroll` 内滚容器、`expand-on-click-node=false`、目录行也导航、导出 `TreeNode`、新增并暴露 `locate` |
| `apps/web/src/views/BrowseView.vue` | `/browse` 页面，文件/目录两种视图 | 增加 `treeRef`、`kind/dirEntries/dirLoading/dirErr/loadSeq` 状态，`openFromRoute` 分流，`loadDir`，目录列表模板，分段面包屑 |
| `apps/web/src/views/ProjectDetailView.vue` | 项目详情页，复用文件树 | `.tree-box` 去掉 `max-height` 与 `overflow`，滚动交给组件 |
| `apps/web/src/views/project-browse-wiring.spec.ts` | 前端接线纪律断言 | 替换整串路径断言，新增滚动、定位、目录视图、竞态、面包屑断言 |

## 测试先行约定

tasks.md 的第 1—4 组在实现前，先向 `project-browse-wiring.spec.ts` 追加本组对应的源码断言（失败），再实现到断言通过；第 5 组负责最终汇总断言、全量单测、构建与手工验证。这样每个任务结束时测试都是绿的，同时保持与 tasks.md 五组任务一一对应。

---

### Task 1: 共享树滚动统一

**对应 tasks.md 任务（权威账本，需求正文以 tasks.md 为准）：**

- 1.1 <!-- comet-task-ref:e4429265-0295-433e-a7a6-19dd31ce69e5 -->
- 1.2 <!-- comet-task-ref:7687ee28-5dfc-4740-b5cf-4f05b110dd46 -->
- 1.3 <!-- comet-task-ref:3752563c-74b0-47fa-81d3-3bcd7a182975 -->


**Files:**
- Modify: `apps/web/src/components/ProjectFileTree.vue`
- Modify: `apps/web/src/views/ProjectDetailView.vue:566`
- Verify only: `apps/web/src/views/BrowseView.vue:140-144`
- Test: `apps/web/src/views/project-browse-wiring.spec.ts`

**Interfaces:**
- Consumes: 现有 `ProjectFileTree` 的 props（`projectId`、`productSlug`、`projectSlug`）与 `loadNode` 行为不变。
- Produces: 组件内滚动契约 `.pft > .filter + .tree-scroll > .tree`；详情页 `.tree-box` 只保留边框/内边距/圆角，不再有 `max-height` / `overflow`。Task 5 的断言依赖这两个选择器与 CSS 声明。

- **Step 1: 先补滚动接线断言（失败）**

  在 `project-browse-wiring.spec.ts` 的「文本展示面限高内滚」组内新增用例：读取 `treeSrc`，断言 `.tree-scroll` 规则同时包含 `max-height: 70vh;` 与 `overflow-y: auto;`；读取 `detailSrc`，断言 `.tree-box` 规则块匹配 `border`、`border-radius`、`padding`，且该规则块内不出现 `max-height`。同时保留现有 `.pane` 70vh 与 `.file-head` sticky 断言不动。

  验证：`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`，预期新增用例失败（`ProjectFileTree.vue` 尚无 `.tree-scroll`，详情页仍有 `max-height: 72vh`）。

- **Step 2: 给树加独立滚动容器**

  修改 `ProjectFileTree.vue` 模板：`el-input.filter` 保持在外，新增 `<div class="tree-scroll">` 包裹 `<el-tree>`；滚动容器只包树，不包过滤框。样式新增 `.tree-scroll { max-height: 70vh; overflow-y: auto; }`，保留 `.pft { min-width: 0; }` 与 `.filter { margin-bottom: var(--kb-space-1); }`。不要给 `.pft` 或页面层加限高。

  验证：`grep -n "tree-scroll\|max-height: 70vh\|overflow-y: auto" apps/web/src/components/ProjectFileTree.vue` 命中新容器与两条声明。

- **Step 3: 移除详情页第二层滚动**

  修改 `ProjectDetailView.vue` 的 `.tree-box`：删除 `max-height: 72vh;` 与 `overflow: auto;`，保留 `border`、`border-radius`、`padding`。`.repo-card` 的 `overflow: hidden` 保持不动，它只负责裁圆角，不再承担滚动。

  验证：`grep -n "tree-box" -A 1 apps/web/src/views/ProjectDetailView.vue` 确认规则中无 `max-height` / `overflow`；`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` 通过 Step 1 新增断言。

- **Step 4: 确认浏览页不需要页面层滚动改动**

  检查 `BrowseView.vue` 的 `.tree-col { width: 320px; flex: none; }` 与 `.pane { max-height: 70vh; overflow-y: auto; }`，本任务不修改这两处；确认左栏高度由组件内 `.tree-scroll` 决定，页面高度不随目录展开增长。

  验证：`grep -n "\.tree-col\|\.pane" apps/web/src/views/BrowseView.vue` 确认两处规则未被改动。

- **Step 5: 运行本任务验证**

  验证：
  - `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`
  - `pnpm test:unit`
  - `pnpm --filter @kb/web build`

- **Step 6: 提交**

  ```bash
  git add apps/web/src/components/ProjectFileTree.vue apps/web/src/views/ProjectDetailView.vue apps/web/src/views/project-browse-wiring.spec.ts
  git commit -m "feat(web): 文件树滚动收敛到组件内 70vh" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

---

### Task 2: 文件树定位能力

**对应 tasks.md 任务（权威账本，需求正文以 tasks.md 为准）：**

- 2.1 <!-- comet-task-ref:00479346-d18b-474a-98a8-177bd642b6bd -->
- 2.2 <!-- comet-task-ref:6b420573-9191-4b03-9654-dc669fd8ed45 -->
- 2.3 <!-- comet-task-ref:9e4ad71f-d675-4b14-8dc9-ae6c3675c21a -->
- 2.4 <!-- comet-task-ref:2227a8eb-01dc-4292-99e1-38835d33927a -->


**Files:**
- Modify: `apps/web/src/components/ProjectFileTree.vue`
- Modify: `apps/web/src/views/BrowseView.vue:20-25,78-85`
- Test: `apps/web/src/views/project-browse-wiring.spec.ts`

**Interfaces:**
- Consumes: Task 1 的 `.tree-scroll` 容器；现有懒加载 `loadNode`、`node-key="path"`。
- Produces:
  - `export interface TreeNode { name: string; path: string; leaf: boolean; size?: number }`
  - `locate(path: string): Promise<TreeNode | null>`，通过 `defineExpose({ locate })` 暴露；`ProjectFileTree` 实例类型包含 `locate`。
  - `BrowseView` 持有 `treeRef`，路由 path 变化时调用 `locate(当前路径)`；Task 3 消费其返回值做文件/目录分流。

- **Step 1: 先补定位断言（失败）**

  在 `project-browse-wiring.spec.ts` 新增「文件树定位能力」断言：`treeSrc` 匹配 `defineExpose({ locate })`、`async function locate(`、`getNode(`、`setCurrentKey(`、`scrollIntoView({ block: 'nearest' })`，且 `locate` 的返回类型标注为 `Promise<TreeNode | null>`；`browseSrc` 匹配 `ref="treeRef"`（或 `:ref` 绑定）与 `treeRef.value?.locate(`。

  验证：`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`，预期新增用例失败。

- **Step 2: 导出节点类型并扩展树实例最小类型**

  在 `ProjectFileTree.vue` 将现有本地 `interface TreeNode` 改为 `export interface TreeNode`。把 `treeRef` 的类型从仅 `{ filter }` 扩展为最小结构：`filter(kw: string): void`、`getNode(key: string): TreeNodeInstance | null`、`setCurrentKey(key: string): void`。另定义组件内的 `TreeNodeInstance`，至少包含 `loaded: boolean`、`expanded: boolean`、`data: TreeNode`、`$el?: HTMLElement`、`expand(callback?: () => void): void`；不要引入 Element Plus 内部类型或 `any`。

  验证：`pnpm --filter @kb/web build`，预期类型检查通过（此时尚未新增 `locate`，build 只验证类型声明本身）。

- **Step 3: 实现根层有限重试 `waitForNode`**

  新增 `waitForNode(key: string): Promise<boolean>`：先 `await nextTick()`，再用 `getNode(key)` 检查；未出现时做约 10 次、每次约 50ms 的短延迟重试；命中返回 `true`，超时返回 `false`。整个函数内部 `try/catch`，任何异常按未命中处理。

  验证：`grep -n "function waitForNode" apps/web/src/components/ProjectFileTree.vue` 命中；`pnpm --filter @kb/web build` 通过。

- **Step 4: 实现 `locate(path)`**

  在 `ProjectFileTree.vue` 新增 `async function locate(path: string): Promise<TreeNode | null>`，严格按以下顺序：
  1. `path` 为空直接返回 `null`；
  2. `filterKw.value = ''` 清空过滤（过滤会 `display:none` 隐藏节点）；
  3. `path.split('/').filter(Boolean)` 得到分段，首段用 `waitForNode` 等待根层加载，失败返回 `null`；
  4. 对最后一段之前的每一级累积前缀调用 `getNode(prefix)`：节点不存在返回 `null`；`!loaded` 时 `await new Promise<void>((resolve) => node.expand(() => resolve()))`；已加载但未展开时直接 `node.expand()`；
  5. 用 `getNode(path)` 取目标，不存在返回 `null`；目标为目录（`!data.leaf`）且未展开时，未加载则等待 `expand` 回调，已加载则直接 `expand()`；
  6. `setCurrentKey(path)`，目标 `$el?.scrollIntoView({ block: 'nearest' })`，返回 `target.data as TreeNode`；
  7. 整个函数包 `try/catch`，异常返回 `null`，不向调用方抛出。

  验证：`grep -n "async function locate\|setCurrentKey\|scrollIntoView" apps/web/src/components/ProjectFileTree.vue`；`pnpm --filter @kb/web build` 通过。

- **Step 5: 暴露 `locate` 并接入浏览页**

  在 `ProjectFileTree.vue` 加 `defineExpose({ locate })`；未调用 `locate` 时组件行为保持不变。在 `BrowseView.vue` 给 `<ProjectFileTree>` 绑定 `ref="treeRef"`，并从组件导入 `type TreeNode`，把 ref 声明为最小结构化类型 `{ locate(path: string): Promise<TreeNode | null> } | null`（不要用 `any`；`InstanceType<typeof ProjectFileTree>` 不保证包含 `defineExpose` 的方法，结构化类型更稳）。在 `openFromRoute` 中，项目就绪且 path 非空时先 `await nextTick()` 再 `await treeRef.value?.locate(p)`。本任务只调用定位、忽略返回值，文件加载逻辑保持不变，分流留到 Task 3。

  验证：`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` 通过 Step 1 新增断言；`pnpm --filter @kb/web build` 通过。

- **Step 6: 运行本任务验证**

  验证：
  - `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`
  - `pnpm test:unit`
  - `pnpm --filter @kb/web build`

- **Step 7: 提交**

  ```bash
  git add apps/web/src/components/ProjectFileTree.vue apps/web/src/views/BrowseView.vue apps/web/src/views/project-browse-wiring.spec.ts
  git commit -m "feat(web): 文件树支持按路径定位" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

---

### Task 3: 目录浏览视图

**对应 tasks.md 任务（权威账本，需求正文以 tasks.md 为准）：**

- 3.1 <!-- comet-task-ref:9253a47b-fdad-4e16-bd43-21728373839d -->
- 3.2 <!-- comet-task-ref:d17eec7b-135c-4b20-bc63-dcaf4e677ccc -->
- 3.3 <!-- comet-task-ref:cf67ac11-b35f-4987-a761-236cfdf17b64 -->
- 3.4 <!-- comet-task-ref:eda1c93b-eeb8-4562-9067-47c0419578df -->


**Files:**
- Modify: `apps/web/src/views/BrowseView.vue`
- Modify: `apps/web/src/components/ProjectFileTree.vue`
- Test: `apps/web/src/views/project-browse-wiring.spec.ts`

**Interfaces:**
- Consumes: Task 2 的 `treeRef.locate(path): Promise<TreeNode | null>` 与 `TreeNode` 类型；`api.ts` 现有 `TreeResp { dirs: string[]; files: Array<{ name: string; size: number }> }`。
- Produces:
  - 页面状态 `kind: 'none' | 'file' | 'dir'`、`dirEntries: TreeNode[]`、`dirLoading: boolean`、`dirErr: string`、`loadSeq: number`。
  - `loadFile(path): Promise<'ok' | 'missing' | 'error'>`、`loadDir(path, seq): Promise<void>`、`openEntry(e: TreeNode): void`。
  - 树行点击契约：`:expand-on-click-node="false"`，`onNodeClick` 对文件与目录都导航到 `/browse/...`。
  - 目录视图 DOM：`.file-head` 内的面包屑/计数/History 条件、`.dir-list`、`.dir-row`、`el-empty description="目录为空"`。

- **Step 1: 先补目录视图断言（失败）**

  在 `project-browse-wiring.spec.ts` 新增「目录浏览视图」断言：`browseSrc` 匹配 `/tree` 请求且位于 `loadDir` 内并带 `params: { path }`；匹配 `kind === 'dir'`、`class="dir-list"`、`kind === 'dir'` 的条目渲染；History 按钮条件为 `v-if="kind === 'file'"`；匹配 `seq !== loadSeq`、`loadFile` 返回类型 `Promise<'ok' | 'missing' | 'error'>`、仅 `r === 'missing'` 才调用 `loadDir`；`treeSrc` 匹配 `:expand-on-click-node="false"`，且 `onNodeClick` 不再有 `if (data.leaf)` 守卫（目录行同样 push `/browse/...`）；`BrowseView` 仍不含 `function loadNode` 与 `function onNodeClick`。

  验证：`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`，预期新增用例失败。

- **Step 2: 增加页面状态与重置函数**

  在 `BrowseView.vue` 增加：`kind`、`dirEntries`、`dirLoading`、`dirErr`、`loadSeq`，并从 `api.ts` 增补 `type TreeResp` 导入。新增 `resetAll()`：清空 `html`、`fileMeta`、`fileErr`、`dirEntries`、`dirErr`，`kind = 'none'`，`dirLoading = false`；不要在这里递增 `loadSeq`（由 `openFromRoute` 负责）。

  验证：`grep -n "const kind\|dirEntries\|dirLoading\|dirErr\|loadSeq\|resetAll" apps/web/src/views/BrowseView.vue` 命中；`pnpm --filter @kb/web build` 通过。

- **Step 3: 把 `loadFile` 改为三态返回**

  将 `loadFile(path)` 返回类型改为 `Promise<'ok' | 'missing' | 'error'>`。函数入口记录 `const seq = loadSeq`；`/file` 响应返回后、Shiki 高亮完成后、以及写 `html/kind/fileErr` 之前都检查 `seq !== loadSeq`，过期请求直接返回 `'error'` 且不覆盖新状态（返回三态之外不加哨兵值；调用方的 `seq` 检查会阻止目录兜底）。成功时保留现有 Shiki 高亮、`markLines()`、`scrollToHashLine()`，设置 `kind = 'file'` 并返回 `'ok'`。捕获错误时保留现有 `fileErr` 文案来源（`reason`/`size`、403「路径越界」、404「文件不存在」、其它「文件加载失败」）；状态 404 返回 `'missing'`，其余（403/413/415/网络等）返回 `'error'`。不要把所有异常都当成目录兜底信号。

  验证：`grep -n "Promise<'ok' | 'missing' | 'error'>\|return 'ok'\|return 'missing'\|return 'error'" apps/web/src/views/BrowseView.vue` 命中。

- **Step 4: 实现 `loadDir(path, seq)`**

  新增 `loadDir(path, seq)`：进入时 `kind = 'dir'`、`dirLoading = true`、`fileErr = ''`（清掉兜底探测留下的「文件不存在」，并让骨架屏在请求期间可见）；`api.get<TreeResp>(\`/projects/${project.value!.id}/tree\`, { params: { path } })`；响应回来后若 `seq !== loadSeq` 直接返回；否则写 `dirEntries`，先目录后文件，路径用 `${path}/${name}` 拼接，文件项带 `size`。`catch` 中同样先判断过期；当前请求失败时保持 `kind = 'dir'`、`dirEntries = []`、`dirErr = '目录加载失败'`。`finally` 只在 `seq === loadSeq` 时把 `dirLoading` 置回 `false`。

  验证：`grep -n "async function loadDir\|params: { path }\|目录加载失败\|seq === loadSeq" apps/web/src/views/BrowseView.vue` 命中。

- **Step 5: 重写 `openFromRoute` 分流**

  按以下顺序实现：`const p = routePath(); const seq = ++loadSeq; resetAll();`；项目为空或 `p` 为空时 `kind = 'none'` 并返回（不发请求）；`await nextTick()` 等树挂载；`const node = await treeRef.value?.locate(p)`；`seq !== loadSeq` 直接返回；`node && !node.leaf` 走 `loadDir(p, seq)`；`node && node.leaf` 走 `loadFile(p)`；`node` 为 `null` 时先 `const r = await loadFile(p)`，仅当 `r === 'missing' && seq === loadSeq` 才 `await loadDir(p, seq)`。保留 `watch(() => route.fullPath, () => void openFromRoute())`。

  验证：`grep -n "function openFromRoute\|r === 'missing'\|await loadDir\|await loadFile" apps/web/src/views/BrowseView.vue` 命中；`pnpm --filter @kb/web build` 通过。

- **Step 6: 增加目录视图模板与条目点击**

  调整 `.pane` 内容：`fileErr` 告警优先；无错误且 `kind !== 'none'` 时渲染统一的 `.file-head`（面包屑、目录项数或文件元信息、`spacer`、仅 `kind === 'file'` 显示 History）；`kind === 'dir'` 时依次渲染 `dirErr` 告警、`dirLoading` 骨架屏、空目录 `el-empty description="目录为空"`、否则 `ul.dir-list > li.dir-row`，每行 `TreeIcon :kind="e.leaf ? 'file' : 'dir'"`、名称、文件大小；`kind === 'none'` 且无错误时保持 `el-empty description="左侧选择文件"`。新增 `openEntry(e)` 统一 `router.push({ path: \`/browse/${productSlug()}/${projectSlug()}/${e.path}\` })`。目录分支不得调用 `loadFile`，也不得渲染 History。

  验证：`grep -n "dir-list\|目录为空\|openEntry\|v-if=\"kind === 'file'\"" apps/web/src/views/BrowseView.vue` 命中；`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` 通过 Step 1 中 `browseSrc` 相关断言（`treeSrc` 的 `expand-on-click-node` 断言待 Step 7 实现后转绿）。

- **Step 7: 树行点击改为文件与目录都导航**

  修改 `ProjectFileTree.vue`：`el-tree` 增加 `:expand-on-click-node="false"`，让行点击不再触发展开、展开箭头仍由 el-tree 自行处理；`onNodeClick(data)` 去掉 `if (data.leaf)` 守卫，文件与目录都 `router.push` 到 `/browse/${props.productSlug}/${props.projectSlug}/${data.path}`。这样项目详情页点击目录行也会进入浏览页的目录视图，两页行为一致。

  验证：`grep -n "expand-on-click-node\|function onNodeClick" -A 3 apps/web/src/components/ProjectFileTree.vue` 确认无 `data.leaf` 条件；`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` 通过 Step 1 全部新增断言；`pnpm --filter @kb/web build` 通过。

- **Step 8: 运行本任务验证**

  验证：
  - `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`
  - `pnpm test:unit`
  - `pnpm --filter @kb/web build`

- **Step 9: 提交**

  ```bash
  git add apps/web/src/views/BrowseView.vue apps/web/src/components/ProjectFileTree.vue apps/web/src/views/project-browse-wiring.spec.ts
  git commit -m "feat(web): 浏览页支持目录视图与下钻" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

---

### Task 4: 文件头路径面包屑

**对应 tasks.md 任务（权威账本，需求正文以 tasks.md 为准）：**

- 4.1 <!-- comet-task-ref:0e5691a2-c632-44ba-9382-69d191950970 -->
- 4.2 <!-- comet-task-ref:c8bbc772-b711-4b2e-84cd-d13aa23b45a3 -->
- 4.3 <!-- comet-task-ref:8435a139-b44e-4491-849a-e472ec6319d2 -->


**Files:**
- Modify: `apps/web/src/views/BrowseView.vue`
- Test: `apps/web/src/views/project-browse-wiring.spec.ts`

**Interfaces:**
- Consumes: `routePath()`、`productSlug()`、`projectSlug()`、Task 2 的 `treeRef.locate`、Task 3 的 `kind` 与 `.file-head`。
- Produces:
  - `pathSegments: ComputedRef<Array<{ name: string; path: string; last: boolean }>>`
  - `gotoDir(prefix: string): void`
  - 面包屑 DOM：非末段 `a.crumb` 调用 `gotoDir(s.path)`；末段 `b.crumb-current` 调用 `treeRef?.locate(s.path)`；段间 `span.crumb-sep`。

- **Step 1: 替换旧断言并补分段断言（失败）**

  在 `project-browse-wiring.spec.ts` 删除「文件头显示文件路径本身」用例中的 `<b>{{ routePath() }}</b>` 整串断言，改为：`browseSrc` 匹配 `routePath().split('/').filter(Boolean)`、`pathSegments`、`function gotoDir`、`v-for="(s, i) in pathSegments"`、`@click="gotoDir(s.path)"`、末段 `treeRef?.locate(s.path)`；继续断言不存在裸 `{{ routePath }}`（不调用函数）。

  验证：`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`，预期旧断言已删除、新断言失败。

- **Step 2: 实现路径分段与目录跳转**

  在 `BrowseView.vue` 增加 `computed` 导入（若尚未导入）与 `pathSegments`：对 `routePath().split('/').filter(Boolean)` 逐段映射 `{ name, path: parts.slice(0, i + 1).join('/'), last: i === parts.length - 1 }`。新增 `gotoDir(prefix)`：`void router.push({ path: \`/browse/${productSlug()}/${projectSlug()}/${prefix}\` })`。根级文件只有一段，`last` 为真，不产生空目录链接。

  验证：`grep -n "pathSegments\|function gotoDir\|split('/')" apps/web/src/views/BrowseView.vue` 命中；`pnpm --filter @kb/web build` 通过。

- **Step 3: 替换文件头路径渲染**

  将 `.file-head` 里的整串 `<b>{{ routePath() }}</b>` 替换为 `v-for="(s, i) in pathSegments"`：`i > 0` 渲染 `/` 分隔符；非末段渲染可点击目录链接并调用 `gotoDir(s.path)`；末段渲染当前段并调用 `treeRef?.locate(s.path)`（只定位，不改路由）。保留 `.file-head` 的 `position: sticky; top: 0`、`History` 按钮、`spacer`、目录项数/文件元信息布局。新增样式：链接色 `var(--kb-link)`、分隔符用 `var(--kb-text-tertiary)`，末段可点击光标。

  验证：`grep -n "crumb\|pathSegments\|gotoDir\|treeRef?.locate" apps/web/src/views/BrowseView.vue` 命中；`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` 通过 Step 1 新增断言。

- **Step 4: 运行本任务验证**

  验证：
  - `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`
  - `pnpm test:unit`
  - `pnpm --filter @kb/web build`

- **Step 5: 提交**

  ```bash
  git add apps/web/src/views/BrowseView.vue apps/web/src/views/project-browse-wiring.spec.ts
  git commit -m "feat(web): 文件头路径面包屑分段跳转" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

---

### Task 5: 测试与验证

**对应 tasks.md 任务（权威账本，需求正文以 tasks.md 为准）：**

- 5.1 <!-- comet-task-ref:8e08a97a-5f0f-423e-944e-e280c8410bfd -->
- 5.2 <!-- comet-task-ref:1a5f02f6-bcde-48a2-aa43-c8caf2b32a19 -->
- 5.3 <!-- comet-task-ref:8494ba7d-de48-4e6d-a862-3a709d24d0cb -->
- 5.4 <!-- comet-task-ref:82f7de07-17e4-477c-b7ec-7f4a9dca94e5 -->
- 5.5 <!-- comet-task-ref:986fa475-285e-4c49-adfa-608dcf162b5c -->


**Files:**
- Modify: `apps/web/src/views/project-browse-wiring.spec.ts`
- Verify only: `ProjectFileTree.vue`、`BrowseView.vue`、`ProjectDetailView.vue`

**Interfaces:**
- Consumes: Task 1—4 产生的全部 DOM、CSS、函数签名与状态名。
- Produces: 可重复执行的接线断言与验收记录；不新增运行时代码。

- **Step 1: 汇总并去重第 1—4 组断言**

  检查 `project-browse-wiring.spec.ts`：保留并整理 Task 1 的 `.tree-scroll` / `.tree-box` 断言、Task 2 的 `defineExpose` / `locate` / `getNode` / `setCurrentKey` / `scrollIntoView` 断言、Task 3 的 `/tree` / `kind === 'dir'` / `.dir-list` / `loadSeq` / `loadFile` 三态断言、Task 4 的 `pathSegments` / `gotoDir` / 末段定位断言。删除已被替换的整串路径旧断言，不要保留重复用例。

  验证：`grep -n "tree-scroll\|defineExpose\|kind === 'dir'\|loadSeq\|pathSegments" apps/web/src/views/project-browse-wiring.spec.ts` 每组均命中。

- **Step 2: 补齐保留项断言**

  确认以下既有断言仍存在且通过：`.pane` 含 `max-height: 70vh` 与 `overflow-y: auto`；`.file-head` 含 `position: sticky; top: 0`；`BrowseView` 无 `function loadNode` / `function onNodeClick`；`ProjectFileTree` 仍有 `/tree` 懒加载与 `/browse/${props.productSlug}/${props.projectSlug}/${data.path}` 跳转。若 Task 3/4 改动导致正则失配，只调整断言以匹配新实现，不放宽到无意义匹配。

  验证：`pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` 全部通过。

- **Step 3: 运行全量单测**

  验证：`pnpm test:unit`，预期 0 失败。若出现与本变更无关的既有失败，记录用例名并在验收记录中区分；与本变更相关的失败必须修复。

- **Step 4: 运行模板类型检查与构建**

  验证：`pnpm --filter @kb/web build`，预期 `vue-tsc --noEmit` 与 `vite build` 均成功，无类型错误、无未使用导入告警导致的失败。

- **Step 5: dev 服务手工验证六个场景**

  用 Node v24.18.0（`nvm use 24.18.0`）启动：`pnpm dev:pg && pnpm migrate`，另开两个终端分别运行 `pnpm dev:api`（端口取 `.env` 的 `KB_API_PORT`，默认 3100）与 `pnpm dev:web`（http://127.0.0.1:5173），逐项确认：
  1. 打开长目录 `/browse/router/fg100/src/router`：页面高度不变，滚轮只滚左侧树，过滤框保持可见。
  2. 直接访问深层文件 URL（如 `.../src/router/config-F3X26Q-ECCEL-OEM-VPN-FF74400000065A4F`）：树逐级展开、文件高亮并滚到可视区，右侧渲染文件内容。
  3. 直接访问目录 URL（如 `.../src/router`）：右侧渲染目录列表（目录在前、文件在后、文件带大小），树展开该目录。
  4. 点击面包屑 `src` / `router`：URL 变为目录路径，右侧切换目录列表，树定位到该目录；点击末段只定位、不改 URL。
  5. 树内点击目录行：进入该目录的浏览视图；点击展开箭头：只展开/收起，右侧内容与 URL 不变。
  6. 打开项目详情页：文件树只有一层滚动条；点击目录行进入浏览页目录视图。

  验证：六项全部符合；若任一项不符，回到对应 Task 修复后重跑 Step 3—4。

- **Step 6: 提交测试收尾**

  ```bash
  git add apps/web/src/views/project-browse-wiring.spec.ts
  git commit -m "test(web): 代码浏览导航接线断言" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

---

## 验收标准

- 四个文件的改动范围与 Design Doc §9 一致，无后端、路由、依赖改动。
- `pnpm test:unit` 与 `pnpm --filter @kb/web build` 全绿。
- 两页文件树都只有组件内一层 70vh 滚动；长目录展开不改变页面高度。
- 文件 URL 与目录 URL 都能直接访问：文件自动展开并高亮，目录渲染列表并展开自身。
- 目录路径在树节点已知时只请求 `/tree`，不请求 `/file`；History 只在文件视图出现。
- 面包屑目录段跳转目录视图，末段只定位；快速切换路由时过期响应不会覆盖新状态。
- 无 path 根路径保持「左侧选择文件」空态且不发请求。
