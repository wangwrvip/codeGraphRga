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
