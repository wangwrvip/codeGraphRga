# web-visual-system Specification

## Purpose
TBD - created by archiving change web-ui-refresh. Update Purpose after archive.
## Requirements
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

