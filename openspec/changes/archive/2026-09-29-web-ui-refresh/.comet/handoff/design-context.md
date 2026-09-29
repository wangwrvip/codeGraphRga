# Comet Design Handoff

- Change: web-ui-refresh
- Phase: design
- Mode: compact
- Context hash: 6b97440a69d2121b77e9da4083ca2191750a9e19c1cdf2e5ed46de9f9e141379

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/web-ui-refresh/proposal.md

- Source: openspec/changes/web-ui-refresh/proposal.md
- Lines: 1-33
- SHA256: 43fc40eead2097a4fb01d7a21ce214706d8cf9b2091876c77c6fce6b55999c49

```md
# web-ui-refresh 提案

## Why

apps/web 管理端当前视觉过于朴素：全站零自定义 CSS（Element Plus 默认主题 + 模板内联 `style` 散落各处），顶栏导航是裸 router-link 平铺，缺乏统一的设计语言。作为团队日常使用的内网知识库门户，需要一套统一、精致的浅色视觉体系，并把导航从顶部横条升级为信息承载更强的左侧树形菜单。

## What Changes

- **布局壳重构**：移除顶部 `el-header` 导航，改为左侧固定树形菜单（`el-menu` 纵向 + 分组子菜单），内容区占满剩余宽度；登录页保持无导航的独立布局。
- **新增全局设计令牌层**：以 CSS 变量定义主色、圆角、间距、阴影、字体层级等令牌，并映射覆盖 Element Plus 主题变量，全站统一取值。
- **全站 15 个视图页美化**：按统一规范重构各页视觉——统一页头（标题/副标题/操作区）、卡片容器、表格与表单观感、空状态、间距与层级；登录页独立美化。
- **内联样式收敛**：散落在模板里的 `style="..."` 收敛到全局样式层与组件 scoped 样式，消除硬编码色值。
- **保持既有行为不回归**：路由路径、keep-alive（评审列表）、滚动还原、通知未读角标、admin 菜单可见性、`data-test` 测试钩子全部保留。

非目标：不改后端/API/schema；不改路由路径与业务逻辑；不做暗色模式；不做窄屏/移动端适配（桌面优先，1280px+）；不更换 UI 框架。

## Capabilities

### New Capabilities

- `web-nav-shell`：Web 布局壳与左侧树形导航——侧栏菜单结构、当前路由高亮、admin 分组可见性、通知未读角标、登录页独立布局。
- `web-visual-system`：全站视觉设计体系——设计令牌层、统一页头/卡片/表格/表单/空状态规范、内联样式收敛、桌面优先布局约束。

### Modified Capabilities

（无——纯呈现层变更，现有 15 个能力的需求行为均不变。）

## Impact

- **代码**：仅 `apps/web/src`——`App.vue`（布局壳重写）、`views/*.vue` ×15、部分 `components/*.vue`、新增全局样式入口与令牌定义；`main.ts` 可能追加样式导入。
- **不涉及**：apps/api、apps/mcp、apps/worker、packages/*、后端 API 与数据结构。
- **测试**：现有单测（装配测试、routes.spec 等）依赖 DOM 结构与 `data-test` 钩子，必须保持通过；`pnpm build`（vue-tsc + vite build）通过。
- **依赖**：不新增运行时依赖（继续 Element Plus 2.9.x + Vue 3.5）。

```

## openspec/changes/web-ui-refresh/design.md

- Source: openspec/changes/web-ui-refresh/design.md
- Lines: 1-52
- SHA256: 6a103b4eeabc3c6a0e5713e290dbdea3817d27c78aa1c7e1ac538c3320b826ea

```md
# web-ui-refresh 设计（高层框架）

> 本文档只定 Open 阶段的高层决策；菜单分组结构、令牌具体取值、页头组件抽象等深度设计在 Design 阶段经 brainstorming 细化（见 Open Questions）。

## Context

apps/web 是 Vue 3.5 + Element Plus 2.9 + Vite 5 的管理端（15 个视图页、10 余个组件），当前全部使用 Element Plus 默认主题，视觉规则以模板内联 `style` 散落各处，布局壳为顶部 `el-header` 平铺导航。现有 16 条路由与大量装配测试（`*.spec.ts`）依赖 DOM 结构与 `data-test` 钩子；`router-view` 对评审列表启用 keep-alive，`scrollBehavior` 依赖其缓存语义。仓库无 sass 依赖，EP 主题以官方 `dist/index.css` 全量引入。

## Goals / Non-Goals

**Goals:**

- 布局壳重构：顶部 `el-header` → 左侧固定树形菜单（纵向 `el-menu` + 分组），内容区占满剩余宽度
- 建立全局设计令牌层（CSS 变量）并映射 Element Plus 主题变量，全站统一视觉取值
- 15 个视图页 + 登录页按统一规范美化（页头、卡片、表格、表单、空状态、间距、字体层级）
- 内联样式收敛到全局样式层与组件 scoped 样式
- 既有行为零回归：路由、keep-alive、滚动还原、通知角标、admin 可见性、测试钩子

**Non-Goals:**

- 暗色模式（令牌层为其预留扩展，本期不实现）
- 窄屏/移动端适配（桌面优先，1280px+）
- 更换 UI 框架、新增运行时依赖、任何后端/路由路径/业务逻辑变更

## Decisions

- **D1 布局壳用 `el-container` 横向组合**：`el-aside`（固定宽度，承载 `el-menu` 竖向 router 模式）+ 右侧 `el-container`（`el-header` 只保留轻量面包屑/用户区或直接并入内容、`el-main` 渲染 `router-view`）。替代方案：自绘 flex 布局——放弃，EP 组件已覆盖且语义更好。
- **D2 导航用 `el-menu`（vertical + `router` 模式）而非 `el-tree`**：菜单本质是导航而非数据树；`el-menu` 的 `default-active`/`el-sub-menu` 原生支持当前路由高亮与分组展开，且自带 EP 主题适配。树形结构由「分组子菜单 → 菜单项」两级表达。
- **D3 主题定制走 CSS 变量运行时覆盖**：在 `src/styles/` 新增令牌定义（`:root` 自定义属性）+ Element Plus 变量映射（覆盖 `--el-color-primary` 等 `--el-*` 变量），不引入 sass 编译主题、不加依赖。替代方案：SCSS `@use` 编译——放弃，需新增 dev 依赖且与现有 `dist/index.css` 引入方式冲突。
- **D4 样式分层**：`src/styles/`（令牌 + 基础重置 + EP 覆盖）在 `main.ts` 全局引入；视图/组件装饰性样式迁入各自 `<style scoped>`。禁止新的装饰性内联 `style`。
- **D5 行为保持策略**：`router-link` 导航语义由 `el-menu` 的 `router` 模式承接；通知未读角标迁入菜单项（保留 `data-test="nav-unread"` 与现有取数逻辑）；退出入口放侧栏；keep-alive `include` 与 `scrollBehavior` 不动。
- **D6 测试兼容**：装配测试依赖的 `data-test` 钩子与关键 DOM 语义结构保留；如个别断言绑定旧布局 DOM（如顶栏 `router-link`），只调整断言至新结构的等价钩子，不改测试意图。

## Risks / Trade-offs

- [装配测试可能绑定旧 DOM 结构] → 保留 `data-test`；逐页跑 `pnpm test:unit`，断言迁移只换选择器不改意图
- [15 页全量改样式体量大，易视觉回归] → 先落令牌层与布局壳，再按「列表页 → 详情页 → 复杂页（Browse/QA/Diff）」分批推进；每批构建 + 单测验证
- [CSS 变量覆盖 EP 优先级不稳] → 覆盖层放在 EP 样式之后引入，令牌统一命名空间，避免碎片化 `!important`
- [el-menu router 模式与动态路由（/projects/:id 等非菜单页）高亮] → `default-active` 需做路径归一映射（详情页归属其入口菜单项）

## Migration Plan

纯前端发布：构建产物替换即可，无数据/接口迁移；回滚 = 回退上一版静态产物。

## Open Questions

- 侧栏菜单的分组结构与命名（9 个入口如何组织为树）
- 主色与令牌具体取值（色板、圆角、阴影梯度）
- 页头/卡片是否抽象为通用组件（如 `PageHeader`）还是纯 CSS 规范类
- 侧栏底部用户区（用户名/角色/退出）的信息密度

（以上全部进入 Design 阶段 brainstorming 与用户确认。）

```

## openspec/changes/web-ui-refresh/tasks.md

- Source: openspec/changes/web-ui-refresh/tasks.md
- Lines: 1-36
- SHA256: 6ff10a1b706b998be0ff18951353034b5c49182454612fdcf1f2b94f327aea3a

```md
# web-ui-refresh 任务清单

> 令牌取值与菜单分组结构以 Design 阶段（brainstorming + Design Doc）确认为准后再实施。

## 1. 设计令牌层与全局样式基座

- [ ] 1.1 新建 `apps/web/src/styles/` 样式层（令牌定义、Element Plus 变量映射、基础重置、页头/卡片/表格/空状态规范类），并在 `main.ts` 中于 EP 样式之后引入
- [ ] 1.2 按 Design Doc 落地令牌取值（主色与功能色、圆角、间距、阴影梯度、字体层级、背景层次）

## 2. 布局壳重构（web-nav-shell）

- [ ] 2.1 重写 `App.vue` 布局壳：`el-aside` 固定侧栏 + 右侧内容区，`el-menu` 竖向树形导航（分组子菜单、router 模式、`default-active` 含动态路由归一映射），移除顶部导航条
- [ ] 2.2 侧栏信息区：品牌标题区、admin 管理分组条件渲染、通知未读角标（保留 `data-test="nav-unread"` 与取数逻辑）、退出入口
- [ ] 2.3 登录页脱离壳层渲染（`/login` 无侧栏，保持 `showNav` 语义）

## 3. 功能页美化（列表/管理/交互页）

- [ ] 3.1 `ProjectListView`：产品分组卡片化 + 统一页头 + 表格观感
- [ ] 3.2 `ReviewListView`、`NotificationsView`、`SubscriptionsView`：统一页头/卡片/筛选区规范
- [ ] 3.3 `ProductManageView`、`UserManageView`、`SettingsView`：统一页头/卡片/表单规范
- [ ] 3.4 `SearchView`、`QaView`：检索/对话界面按新规范美化（结果区、会话列表、气泡样式）

## 4. 详情与复杂页美化

- [ ] 4.1 `ProjectDetailView`：项目信息头部 + 分区卡片
- [ ] 4.2 `ReviewDetailView` 及其子面板（`ReviewFilesPanel`、`ReviewCommentList`）：左右分栏视觉统一
- [ ] 4.3 `BrowseView`（含 `ProjectFileTree`、`TreeIcon`）、`HistoryView`、`CommitDiffView`（`DiffViewer`）：文件树/时间线/代码对比区视觉统一
- [ ] 4.4 通用组件美化：`StatusBadge`、`SyncEventTimeline`、`ProjectFormDialog`、`ProjectNotFound`、`ImpactPanel`
- [ ] 4.5 `LoginView` 品牌化独立视觉

## 5. 收敛与回归验证

- [ ] 5.1 全站内联样式清扫：审计视图/组件模板，装饰性 `style="..."` 与硬编码色值清零（布局性最小内联允许保留并注释）
- [ ] 5.2 装配测试兼容：如断言绑定旧顶栏 DOM 则迁移到新结构等价钩子（只换选择器不改意图），`pnpm test:unit` 全绿
- [ ] 5.3 `pnpm build`（vue-tsc + vite build）通过
- [ ] 5.4 按 spec 验收场景走查：1280px+ 无横向滚动、菜单高亮/角标/admin 可见性/退出、keep-alive 与滚动还原不回归

```

## openspec/changes/web-ui-refresh/specs/web-nav-shell/spec.md

- Source: openspec/changes/web-ui-refresh/specs/web-nav-shell/spec.md
- Lines: 1-54
- SHA256: cf4a3415eaf0f99f137e05b2bf3e23af04813475310274583ef9e09721de8237

```md
# web-nav-shell delta spec

## ADDED Requirements

### Requirement: 左侧树形导航布局壳
Web 管理端 SHALL 以左侧固定树形菜单（分组子菜单 + 菜单项）作为全局导航，取代原顶部 `el-header` 横条；内容区 SHALL 占据侧栏右侧全部宽度并渲染路由视图。登录页 SHALL 保持无导航的独立布局。

#### Scenario: 登录后进入全站任意页面
- **WHEN** 已登录用户访问除 `/login` 外的任意路由
- **THEN** 页面呈现左侧树形菜单与右侧内容区，顶部不再出现导航条

#### Scenario: 登录页无导航
- **WHEN** 未登录用户访问 `/login`
- **THEN** 页面不渲染侧栏导航，呈现独立的全屏登录布局

### Requirement: 当前路由菜单高亮
侧栏菜单 SHALL 高亮当前路由对应的菜单项；对无专属菜单项的动态路由（如项目详情、评审详情、浏览页、历史/diff 页），SHALL 归属到其入口菜单项（项目列表/评审）高亮。

#### Scenario: 访问有专属菜单项的页面
- **WHEN** 用户访问 `/reviews`
- **THEN** 评审菜单项处于激活高亮状态

#### Scenario: 访问动态路由详情页
- **WHEN** 用户访问 `/projects/123` 或 `/reviews/45`
- **THEN** 侧栏分别高亮「项目」与「评审」菜单项

### Requirement: 管理菜单按角色可见
产品管理与用户管理入口 SHALL 仅对 admin 角色可见；普通用户 SHALL 不渲染该分组。

#### Scenario: 普通用户
- **WHEN** role=user 的用户查看侧栏
- **THEN** 侧栏不出现产品管理与用户管理入口

#### Scenario: 管理员
- **WHEN** role=admin 的用户查看侧栏
- **THEN** 侧栏出现管理分组及其两个入口

### Requirement: 通知未读角标
通知菜单项 SHALL 显示服务端未读数角标（大于 99 显示 99+），未读数为 0 时 SHALL 隐藏角标；取数逻辑与现状一致（路由变化时拉取最小请求、失败静默）。

#### Scenario: 存在未读通知
- **WHEN** 服务端返回 unread=3
- **THEN** 通知菜单项显示角标 3

#### Scenario: 无未读
- **WHEN** 服务端返回 unread=0 或请求失败
- **THEN** 通知菜单项不显示角标

### Requirement: 退出登录入口
侧栏 SHALL 提供退出入口；点击后 SHALL 调用 `/auth/logout` 并跳转 `/login`。

#### Scenario: 退出
- **WHEN** 用户点击退出
- **THEN** 系统调用登出接口并导航到 `/login`

```

## openspec/changes/web-ui-refresh/specs/web-visual-system/spec.md

- Source: openspec/changes/web-ui-refresh/specs/web-visual-system/spec.md
- Lines: 1-56
- SHA256: 7aa5d13dc2b63a254fd610c6367aeb394a77d6a88f3a714e819f0ac73c86eb36

```md
# web-visual-system delta spec

## ADDED Requirements

### Requirement: 全局设计令牌层
系统 SHALL 提供以 CSS 变量表达的设计令牌层（主色、功能色、圆角、间距、阴影、字体层级、背景层次），并将 Element Plus 主题变量映射到令牌，使全站组件视觉取值统一；装饰性样式 SHALL NOT 再使用散落的硬编码色值。

#### Scenario: 令牌统一生效
- **WHEN** 任一页面渲染 Element Plus 组件（按钮/表格/表单等）
- **THEN** 组件的主题色、圆角、阴影取值来自令牌层定义，与全站一致

### Requirement: 统一页头规范
各视图页 SHALL 呈现统一的页头结构（页面标题、可选副标题/说明、右侧操作区），全站页头视觉与排版一致。

#### Scenario: 进入任一功能页
- **WHEN** 用户进入项目列表、检索、问答、评审、订阅、设置、通知或管理页
- **THEN** 页面顶部呈现统一规范的页头（标题 + 操作区），样式与其它页面一致

### Requirement: 统一内容容器规范
列表、表单、详情等内容区块 SHALL 使用统一的卡片容器规范（背景、圆角、边框、内边距、阴影），表格与表单观感全站一致；空数据状态 SHALL 呈现统一的空状态视觉。

#### Scenario: 列表页
- **WHEN** 用户打开项目列表或评审列表
- **THEN** 数据表格位于统一卡片容器内，表格行高、表头、边框样式与全站一致

#### Scenario: 空数据
- **WHEN** 某列表暂无数据
- **THEN** 呈现统一的空状态提示视觉

### Requirement: 登录页独立美化
登录页 SHALL 呈现品牌化的独立视觉（页面标识、居中卡片、背景层次），与全站令牌一致。

#### Scenario: 打开登录页
- **WHEN** 未登录用户访问 `/login`
- **THEN** 页面呈现品牌标识与美化后的登录卡片，视觉取值来自全站令牌

### Requirement: 内联样式收敛
视图与组件模板中的装饰性内联 `style` SHALL 收敛到全局样式层或组件 scoped 样式；重构后的页面 SHALL NOT 新增装饰性内联样式。

#### Scenario: 收敛后审视
- **WHEN** 检查重构后任一视图模板
- **THEN** 不存在硬编码色值/间距的装饰性内联样式，视觉规则来自样式层

### Requirement: 桌面优先布局约束
全站 SHALL 以桌面浏览器（≥1280px 宽）为第一优先适配目标，正常使用流程中页面主体 SHALL NOT 出现横向滚动或明显错位。

#### Scenario: 1280px 桌面视口
- **WHEN** 浏览器视口宽度 ≥1280px
- **THEN** 侧栏与内容区正常排布，页面主体无横向滚动条

### Requirement: 既有行为零回归
视觉重构 SHALL NOT 改变路由路径、业务逻辑与既有交互机制：评审列表 keep-alive 缓存、返回滚动还原、通知角标取数、admin 页面守卫、装配测试依赖的 `data-test` 钩子 SHALL 保持可用；`pnpm test:unit` 与 `pnpm build` SHALL 通过。

#### Scenario: 回归验证
- **WHEN** 重构完成后运行单元测试与构建
- **THEN** `pnpm test:unit` 全部通过、`pnpm build`（vue-tsc + vite build）成功

```
