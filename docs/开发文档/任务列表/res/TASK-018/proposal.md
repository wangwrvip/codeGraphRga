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
