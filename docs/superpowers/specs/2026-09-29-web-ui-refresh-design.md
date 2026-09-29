---
comet_change: web-ui-refresh
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-29-web-ui-refresh
status: final
---

# web-ui-refresh 深度技术设计

> 上游：`openspec/changes/web-ui-refresh/`（proposal / design 高层框架 / specs 两能力 / tasks）。本文是对高层框架的深度细化：令牌取值、布局壳实现、页面规范、测试策略与边界条件。需求以 OpenSpec delta spec 为准，本文不重复需求。

## 1. 背景与现状约束

apps/web（Vue 3.5 + Element Plus 2.9 + Vite 5，zh-CN locale）15 个视图页 + 10 余个组件，现状：EP 默认主题全量 `dist/index.css` 引入、零自定义 CSS、装饰样式散落为模板内联 `style` 与各页重复的 scoped `.head`。硬约束：

- 16 条路由路径不变；`App.vue` 的 keep-alive `include: ['ReviewListView']` 与 `router.scrollBehavior` 的缓存语义不动。
- 装配测试（`*.spec.ts`）依赖 DOM 与 `data-test` 钩子（如 `nav-unread`、`mine`、`token-*`）。
- 通知角标取数：路由变化时 `pageSize=1` 最小请求、失败静默（`App.vue` 现逻辑原样迁移）。
- 仓库无 sass 依赖，不加新依赖。
- 桌面优先 ≥1280px；不做暗色模式（令牌为暗色预留结构但本期不实现）。

## 2. 布局壳（web-nav-shell 实现）

### 2.1 结构

```
App.vue
└─ el-container（横向，min-height:100vh）
   ├─ el-aside（宽 232px，v-if="showShell"）
   │  ├─ .kb-brand：◆ 产品代码知识库（品牌区，高 ~64px）
   │  ├─ el-menu（router 模式、vertical、:default-active="activeMenu"、菜单区 flex:1 可滚动）
   │  │  ├─ el-menu-item-group「总览」→ el-menu-item index="/"
   │  │  ├─ el-menu-item-group「知识库」→ /search、/qa
   │  │  ├─ el-menu-item-group「协作」→ /reviews、/notifications（内嵌角标）
   │  │  ├─ el-menu-item-group「设置」→ /settings/subscriptions、/settings
   │  │  └─ el-menu-item-group「管理」（v-if isAdmin）→ /products、/users
   │  └─ .kb-aside-footer：用户名 · 角色标签 + 退出按钮
   └─ el-container → el-main（router-view + keep-alive 原样）
```

- `showShell = route.path !== '/login'`：登录页整个侧栏壳不渲染（原 `showNav` 语义扩展）。
- 分组用 `el-menu-item-group`（扁平、不可折叠、全部一级可达）——用户已确认的菜单结构。

### 2.2 activeMenu 归一（`src/nav.ts` 纯函数）

```ts
// 最长前缀优先的映射表（顺序即优先级）
const PREFIX_MAP: Array<[prefix, menu]> = [
  ['/settings/subscriptions', '/settings/subscriptions'],
  ['/settings', '/settings'],
  ['/projects', '/'], ['/browse', '/'], ['/history', '/'], ['/diff', '/'],
  ['/reviews', '/reviews'],
];
export function resolveActiveMenu(path: string): string  // 命中前缀返回归属菜单项；未命中返回 path 原样（/search、/qa、/、/notifications、/products、/users 自高亮）
```

App.vue 内 `computed(() => resolveActiveMenu(route.path))` 绑定 `:default-active`（EP menu 对该 prop 响应式更新）。

### 2.3 行为迁移清单

| 现状 | 迁移去向 |
|---|---|
| `router-link` ×9 | `el-menu` router 模式 `index=path` |
| `el-badge unread`（`data-test="nav-unread"`） | 通知 menu-item 内，钩子与取数 watchEffect 原样 |
| `isAdmin` 判定（ensureAuthState） | 原样，驱动管理分组 `v-if` |
| 退出按钮 | 侧栏底部用户区，`api.post('/auth/logout')` + `push('/login')` 原样 |
| keep-alive include / scrollBehavior | 不动 |

## 3. 设计令牌（web-visual-system 核心）

### 3.1 文件分层（`apps/web/src/styles/`）

```
index.css            入口：@import 以下四个
tokens.css           :root { --kb-* } 令牌 + --el-* 映射（唯一写映射的地方）
element-overrides.css  .el-menu/.el-table/.el-card 等观感覆盖（全局选择器只在此文件）
base.css             重置、字体栈、滚动条、body 底色
components.css       .kb-card/.kb-filters/.kb-page 等规范类
```

`main.ts` 顺序：`element-plus/dist/index.css` → `./styles/index.css`（之后引入保证覆盖优先级，不用 `!important`）。

### 3.2 令牌取值表

**色彩**

| 令牌 | 值 | 映射 |
|---|---|---|
| `--kb-primary` | `#4F46E5` | `--el-color-primary` |
| `--kb-primary-light-3/5/7/8/9` | `#847FED / #A7A2F2 / #CAC7F7 / #DBD9FA / #EDEBFC` | `--el-color-primary-light-N` |
| `--kb-primary-dark-2` | `#3F38B7` | `--el-color-primary-dark-2` |
| `--kb-bg-app` | `#F6F7FB` | body/主区底色 |
| `--kb-bg-card` / `--kb-bg-sidebar` | `#FFFFFF` | 卡片与侧栏 |
| `--kb-border` | `#E5E7EB` | `--el-border-color` 系 |
| `--kb-text-primary / secondary / tertiary` | `#111827 / #4B5563 / #909399` | `--el-text-color-primary/regular/secondary` |
| 表头底 | `#F9FAFB`（element-overrides 内取 `--kb-bg-muted`） | |

功能色（success/warning/danger/info）沿用 EP 默认，不覆盖。

**圆角 / 间距 / 阴影 / 字体**

| 类别 | 令牌与取值 |
|---|---|
| 圆角 | `--kb-radius-sm 6px`（tag/小件，→`--el-border-radius-small`）、`--kb-radius-md 8px`（按钮/输入框，→`--el-border-radius-base`）、`--kb-radius-lg 12px`（卡片/弹层）、`--kb-radius-full 999px` |
| 间距 | `--kb-space-1..8 = 4/8/12/16/20/24/32/40px`；内容区 padding 24、卡片内 20、块间距 16–24 |
| 阴影 | `--kb-shadow-sm 0 1px 2px rgba(16,24,40,.05)`、`--kb-shadow-md 0 4px 12px rgba(16,24,40,.06)`、`--kb-shadow-lg 0 8px 24px rgba(16,24,40,.10)`；卡片默认 border+sm，浮层 lg |
| 字体 | 系统栈 `-apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif`；层级：页标题 20/600、区块标题 16/600、正文 14/400、辅助 13、次要 12；行高 1.6 |

暗色预留：令牌全部收敛在 `tokens.css` 的 `:root` 单一来源，未来暗色只需在该文件加 `[data-theme="dark"]` 覆盖块。

## 4. 页面规范

### 4.1 `PageHeader.vue`（新增轻组件）

props：`title: string`、`description?: string`；slot `actions`（右侧操作区）。替换各视图手写的 `.head` flex（当前 15 页重复模式）。视觉：20px/600 标题 + 13px 次色描述 + 右对齐操作区，底部 16px 间距接内容。

### 4.2 规范类（components.css）

- `.kb-page`：内容区统一 padding（24px）与最大宽度约束（宽屏表格页不约束，表单/文本页 `max-width: 1080px` 由页面自选）
- `.kb-card`：白底 / `--kb-radius-lg` / `--kb-border` 边框 / `--kb-shadow-sm` / 内边距 20px；列表、表单、详情分区统一容器
- `.kb-filters`：筛选行 flex、gap 8、下接 12px 间距
- 表格（element-overrides）：表头 `--kb-bg-muted` 底 + 600 字重、去纵向边框、行 hover `--kb-bg-app`、外层用 `.kb-card` 包裹时去双线
- 空状态：统一 `el-empty`（`description` 文案随页面），置于卡片内居中
- 登录页：品牌标识（◆ + 产品名）+ 居中卡片（`--kb-radius-lg`、`--kb-shadow-lg`）+ 背景以 `--kb-primary-light-9 → --kb-bg-app` 渐变垫层次

### 4.3 内联样式收敛口径

装饰性 `style="..."`（色值、间距、圆角、阴影）全部迁入 scoped/全局样式；仅允许保留**布局语义且无令牌可表达**的最小内联（如临时 `flex:1` 占位——优先也迁入 scoped）。重构后 `apps/web/src` 中 `#[0-9a-fA-F]{3,6}` 硬编码色值只允许出现在 `tokens.css`。

## 5. 实施顺序（对齐 tasks.md）

1. 令牌层 + 样式基座（tasks 1.x）→ 2. 布局壳 + nav.ts（2.x，先 TDD nav.spec）→ 3. 功能页（3.x）→ 4. 详情/复杂页 + 组件 + 登录页（4.x）→ 5. 内联清扫 + 回归（5.x）。每批完成即跑 `pnpm test:unit` + `pnpm build`。

## 6. 测试策略

- **新增单测**：`src/nav.spec.ts`——`resolveActiveMenu` 覆盖：静态页原样返回、`/projects/123`→`/`、`/browse/a/b/c`→`/`、`/history/x/y`→`/`、`/diff/x/y`→`/`、`/reviews/45`→`/reviews`、`/settings/subscriptions` 优先于 `/settings` 前缀、未知路径原样。
- **存量回归**：全部 `data-test` 保留；先用 `grep` 盘点引用旧顶栏结构（`App.vue`/`router-link`）的 spec，若有则只把断言迁移到新结构等价钩子，不改测试意图；`pnpm test:unit` 与 `pnpm build` 全绿。
- **手动走查**：两份 delta spec 全部 17 个场景逐条对照（重点：1280px 无横滚、菜单高亮、角标、admin 可见性、退出、keep-alive 返回还原）。

## 7. 边界条件与风险

- **EP menu 高亮与 keep-alive**：`default-active` 绑定 computed，路由切换即时更新；keep-alive 缓存页不重复挂载，无影响。
- **`/settings/subscriptions` 与 `/settings` 前缀重叠**：映射表按最长前缀优先排序解决（nav.ts 单测固化）。
- **el-menu 内嵌 badge 布局**：menu-item 内容为 flex（文字 + badge），badge 独立元素不参与 index 匹配。
- **EP 变量覆盖不全**（hover/active/group 标题色）→ 集中在 element-overrides.css 覆盖 `.el-menu-item.is-active`、`.el-menu-item-group__title` 等，全部取 `--kb-*` 令牌。
- **视觉回归面大** → 分批推进 + 每批构建验证；复杂页（Browse 左树右文、QA 会话流、Diff 对比）单独走查。
- **vue-tsc 严格模式**：PageHeader props 类型完整；nav.ts 导出带签名。

## 8. 决策记录（对高层框架的细化，不改变 D1–D6）

- 侧栏固定 232px（不折叠）：桌面优先 + 9 入口全部一级可见，无需折叠交互。
- 菜单分组用 `el-menu-item-group` 而非 `el-sub-menu`：用户确认的扁平结构，信息一级可达。
- `PageHeader` 做轻组件而非纯 CSS 类：各页 head 是「标题+描述+操作区」的重复结构，组件化消灭 15 处重复且保证一致；卡片用 CSS 类（结构各异，类比组件灵活）。
- 角标/退出/角色可见性的逻辑代码从 App.vue 原样迁移，不重写取数与守卫逻辑。
