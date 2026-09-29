---
change: web-ui-refresh
design-doc: docs/superpowers/specs/2026-09-29-web-ui-refresh-design.md
base-ref: b87f62801af48f98836793875343b71d60e35b87
archived-with: 2026-09-29-web-ui-refresh
---

# web-ui-refresh 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 apps/web 建立统一浅色视觉体系（设计令牌层 + Element Plus 变量映射 + 全站 15 页美化），并把顶部导航重构为左侧树形菜单布局壳，全程零行为回归。

**Architecture:** 新增 `apps/web/src/styles/` 四文件样式层（tokens / base / element-overrides / components）在 EP 样式之后引入以获得覆盖优先级；`App.vue` 重写为 `el-aside + el-menu`（router 模式）布局壳，动态路由高亮归一抽成 `src/nav.ts` 纯函数（唯一新增测试 `nav.spec.ts`，TDD）；15 个视图与 10 个组件按「PageHeader 轻组件 + .kb-card/.kb-filters/.kb-page 规范类」逐批重构，装饰性内联样式与硬编码色值清零（色值只允许出现在 tokens.css）。本仓 `.vue` 不做渲染单测，装配测试是 readFileSync 源码正则断言（node 环境）——模板重构的回归防线是「保真这些正则 + vue-tsc build + 存量测试全绿」。

**Tech Stack:** Vue 3.5 + Element Plus 2.9（zh-CN locale）+ Vite 5 + vue-tsc；无 sass、零新增依赖；vitest 2.1（根配置，`environment: 'node'`，include `apps/**/*.spec.ts`）。

**Spec:** 需求以 OpenSpec delta spec 为准（`openspec/changes/web-ui-refresh/specs/web-nav-shell/spec.md` 9 场景 + `specs/web-visual-system/spec.md` 8 场景，共 17 个验收场景）；令牌取值、布局壳结构、页面规范以深度设计 `docs/superpowers/specs/2026-09-29-web-ui-refresh-design.md` 为准。

## Global Constraints

- 只改 `apps/web/src/**`；不碰 apps/api、apps/mcp、apps/worker、packages/*、路由表 `routes.ts`、`router.ts`（scrollBehavior 不动）、各 `package.json`（**不新增任何依赖**）。
- 16 条路由路径不变；`App.vue` 的 `keep-alive :include="['ReviewListView']"` 与 `router.ts` 的 `scrollBehavior` 缓存语义不动。
- `main.ts` 引入顺序固定：`element-plus/dist/index.css` → `./styles/index.css`（之后引入者胜，全站禁用 `!important`）。
- 全部 `data-test` 钩子原样保留（`nav-unread`、`mine`、`reviews`、`qa-*`、`sub-*`、`pref-*`、`token-*`、`revoke-*`、`unread-only`、`note-*` 等）。
- 重构后 `apps/web/src` 中 `#[0-9a-fA-F]{3,8}` 硬编码色值**只允许出现在 `styles/tokens.css`**（EP 功能色引用 `var(--el-color-danger)` 等变量不算硬编码）。
- 装饰性模板内联 `style="..."` 清零；仅允许保留「布局语义且无令牌可表达」的动态绑定内联（`CommitDiffView.vue` 与 `ReviewFilesPanel.vue` 的 `:style="{ paddingLeft: 8 + row.depth * 14 + 'px' }"` 文件树缩进），保留处必须带注释。
- 装配测试迁移原则：**只把断言的选择器/取值形态迁到新结构等价物，不改测试意图、不减断言条数**（本计划已逐条列出需迁移的断言与其新写法）。
- 桌面优先 ≥1280px，页面主体无横向滚动；不做暗色模式（令牌为暗色预留结构但本期不实现）。
- 所有产物文案 zh-CN。

## 验证命令（全计划统一）

| 用途 | 命令 | 说明 |
|---|---|---|
| 单文件快跑 | `pnpm vitest run <spec 路径>`（在仓库根执行） | vitest 是根级配置，apps/web 无自己的 test script |
| 阶段回归 | `pnpm test:unit`（仓库根） | 等价 `vitest run --exclude "**/*.int.spec.ts"`，覆盖 apps/packages 全部单测 |
| 构建+类型 | `pnpm --filter @kb/web build` | = `vue-tsc --noEmit && vite build`，web 唯一类型防线 |
| 本地走查 | `pnpm dev:web`（根）后开 http://localhost:5173 | 需后端时按 CLAUDE.md：`pnpm dev:pg && pnpm migrate && pnpm dev:api`（+ `pnpm dev:worker`） |

## 文件结构总览

```
apps/web/src/
├─ main.ts                      [改] 追加一行样式引入
├─ App.vue                      [改] 布局壳整体重写（Task 3）
├─ nav.ts                       [新] resolveActiveMenu 纯函数（Task 2）
├─ nav.spec.ts                  [新] 唯一新增测试（Task 2）
├─ auth-state.ts                [改] 追加 username 缓存（Task 3）
├─ styles/                      [新] 样式层（Task 1）
│  ├─ index.css                 入口：@import 四文件
│  ├─ tokens.css                :root 令牌 + --el-* 映射（全仓唯一硬编码色值处）
│  ├─ base.css                  重置/字体/滚动条/body 底色
│  ├─ element-overrides.css     .el-* 观感覆盖（全局 EP 选择器只在此文件）
│  └─ components.css            .kb-page/.kb-card/.kb-filters/.kb-page-header/侧栏类
├─ components/PageHeader.vue    [新] 轻组件（Task 4）
├─ views/*.vue  ×15             [改] 阶段 3/4 逐批重构
└─ components/*.vue ×10         [改] 阶段 3/4 逐批重构
```

## 令牌映射表（Task 1 产出，后续所有任务引用此表）

**色值映射（旧硬编码 → 令牌）：**

| 旧值 | 替换为 |
|---|---|
| `#0969da` | `var(--kb-link)` |
| `#1a7f37` | `var(--kb-success-text)` |
| `#cf222e` | `var(--kb-danger-text)` |
| `#e6ffec` / `#ffebe9` | `var(--kb-add-bg)` / `var(--kb-del-bg)` |
| `#fff8c5` / `#9a6700` | `var(--kb-hl-bg)` / `var(--kb-hl-text)` |
| `#54aeff` / `#656d76`（TreeIcon） | `var(--kb-icon-dir)` / `var(--kb-icon-file)` |
| `#409eff`（EP 旧主色蓝） | `var(--kb-primary)` |
| `#f56c6c` / `#e6a23c`（EP 功能色） | `var(--el-color-danger)` / `var(--el-color-warning)` |
| `#eee` / `#f2f3f5` / `#f0f0f0` / `#dcdfe6` | `var(--kb-border)` |
| `#fafafa` / `#f7f8fa` / `#f5f7fa` / `#fafbfc` / `#f4f4f5` | `var(--kb-bg-subtle)` |
| `#888` / `#999` / `#aaa` / `#909399` | `var(--kb-text-tertiary)` |
| `#57606a` / `#606266` / `#6e7781` | `var(--kb-text-secondary)` |
| `#ecf5ff` / `#eaf3ff` / `#f5f9ff` / `#f0f6fc` | `var(--kb-primary-light-9)` |
| `#fff`（背景语义） | `var(--kb-bg-card)` |
| `border-radius: 4px` | `var(--kb-radius-sm)` |

**内联样式迁移口径：** 静态 `style="..."`（margin/width/display/color 等）全部迁入该文件 scoped 样式或规范类；组件定宽（如 `width: 220px` 的 select/input）迁为 scoped 类（示例命名 `.f-project { width: 220px; }`）；唯一豁免是两处文件树缩进动态 `:style`（保留 + 注释）。

---

## 阶段 1：设计令牌层与全局样式基座（tasks.md 1.1 + 1.2）

### Task 1: 创建 styles 样式层五文件并接入 main.ts

**Files:**
- Create: `apps/web/src/styles/index.css`
- Create: `apps/web/src/styles/tokens.css`
- Create: `apps/web/src/styles/base.css`
- Create: `apps/web/src/styles/element-overrides.css`
- Create: `apps/web/src/styles/components.css`
- Modify: `apps/web/src/main.ts:1-8`

**Interfaces（产出，后续任务全部依赖）:**
- CSS 自定义属性：`--kb-primary`、`--kb-primary-light-3/5/7/8/9`、`--kb-primary-dark-2`、`--kb-bg-app/card/sidebar/muted/subtle`、`--kb-border`、`--kb-text-primary/secondary/tertiary`、`--kb-link`、`--kb-success-text`、`--kb-danger-text`、`--kb-add-bg`、`--kb-del-bg`、`--kb-hl-bg`、`--kb-hl-text`、`--kb-icon-dir`、`--kb-icon-file`、`--kb-radius-sm/md/lg/full`、`--kb-space-1..8`（4/8/12/16/20/24/32/40px）、`--kb-shadow-sm/md/lg`、`--kb-font-family/size-title/weight-title/size-section/weight-section/size-body/size-assist/size-minor/line-height/mono`
- 规范类：`.kb-page`、`.kb-page--narrow`、`.kb-card`、`.kb-filters`、`.kb-page-header`（含 `__title/__desc/__actions/__main`）、`.kb-shell`、`.kb-aside`、`.kb-brand`（含 `__mark`）、`.kb-menu`、`.kb-menu__label`、`.kb-aside-footer`（含 `__user`）

- [x] **Step 1: 写 `apps/web/src/styles/tokens.css`（全文件）**

```css
/* ==========================================================================
   设计令牌单一来源（web-visual-system）
   全仓唯一允许出现硬编码色值的文件；Element Plus 主题变量映射也只写在这里。
   暗色模式预留：未来只需在此追加 [data-theme="dark"] 覆盖块，不动其它文件。
   ========================================================================== */
:root {
  /* —— 主色（indigo）—— */
  --kb-primary: #4F46E5;
  --kb-primary-light-3: #847FED;
  --kb-primary-light-5: #A7A2F2;
  --kb-primary-light-7: #CAC7F7;
  --kb-primary-light-8: #DBD9FA;
  --kb-primary-light-9: #EDEBFC;
  --kb-primary-dark-2: #3F38B7;

  /* —— 背景层次 —— */
  --kb-bg-app: #F6F7FB;      /* body / 主内容区底色 */
  --kb-bg-card: #FFFFFF;     /* 卡片 */
  --kb-bg-sidebar: #FFFFFF;  /* 侧栏 */
  --kb-bg-muted: #F9FAFB;    /* 表头等弱底 */
  --kb-bg-subtle: #F5F7FA;   /* 次级弱底（pre / 明文令牌块 / hover 行统一取值） */

  /* —— 边框 / 文本 —— */
  --kb-border: #E5E7EB;
  --kb-text-primary: #111827;
  --kb-text-secondary: #4B5563;
  --kb-text-tertiary: #909399;

  /* —— 内容语义色（迁移自散落硬编码；链接 / 差异 / 高亮 / 图标）—— */
  --kb-link: #0969DA;        /* 站内文本链接（← 项目首页 / browse 等） */
  --kb-success-text: #1A7F37;/* 差异新增计数 / 评审链接绿 */
  --kb-danger-text: #CF222E; /* 差异删除计数 */
  --kb-add-bg: #E6FFEC;      /* diff 新增行底 */
  --kb-del-bg: #FFEBE9;      /* diff 删除行底 */
  --kb-hl-bg: #FFF8C5;       /* 代码行高亮 / 超限徽标底 */
  --kb-hl-text: #9A6700;     /* 高亮底上的深色文字 */
  --kb-icon-dir: #54AEFF;    /* TreeIcon 目录图标 */
  --kb-icon-file: #656D76;   /* TreeIcon 文件图标 */

  /* —— 圆角 —— */
  --kb-radius-sm: 6px;    /* tag / 小件 */
  --kb-radius-md: 8px;    /* 按钮 / 输入框 */
  --kb-radius-lg: 12px;   /* 卡片 / 弹层 */
  --kb-radius-full: 999px;

  /* —— 间距 —— */
  --kb-space-1: 4px;
  --kb-space-2: 8px;
  --kb-space-3: 12px;
  --kb-space-4: 16px;
  --kb-space-5: 20px;
  --kb-space-6: 24px;
  --kb-space-7: 32px;
  --kb-space-8: 40px;

  /* —— 阴影 —— */
  --kb-shadow-sm: 0 1px 2px rgba(16, 24, 40, 0.05);
  --kb-shadow-md: 0 4px 12px rgba(16, 24, 40, 0.06);
  --kb-shadow-lg: 0 8px 24px rgba(16, 24, 40, 0.10);

  /* —— 字体 —— */
  --kb-font-family: -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  --kb-font-size-title: 20px;
  --kb-font-weight-title: 600;
  --kb-font-size-section: 16px;
  --kb-font-weight-section: 600;
  --kb-font-size-body: 14px;
  --kb-font-size-assist: 13px;
  --kb-font-size-minor: 12px;
  --kb-line-height: 1.6;
  --kb-font-mono: Menlo, Consolas, monospace;

  /* —— Element Plus 主题变量映射（唯一写映射处；success/warning/danger/info 沿用 EP 默认不覆盖）—— */
  --el-color-primary: var(--kb-primary);
  --el-color-primary-light-3: var(--kb-primary-light-3);
  --el-color-primary-light-5: var(--kb-primary-light-5);
  --el-color-primary-light-7: var(--kb-primary-light-7);
  --el-color-primary-light-8: var(--kb-primary-light-8);
  --el-color-primary-light-9: var(--kb-primary-light-9);
  --el-color-primary-dark-2: var(--kb-primary-dark-2);
  --el-border-color: var(--kb-border);
  --el-border-color-light: var(--kb-border);
  --el-border-color-lighter: var(--kb-border);
  --el-border-color-extra-light: var(--kb-border);
  --el-text-color-primary: var(--kb-text-primary);
  --el-text-color-regular: var(--kb-text-secondary);
  --el-text-color-secondary: var(--kb-text-tertiary);
  --el-border-radius-base: var(--kb-radius-md);
  --el-border-radius-small: var(--kb-radius-sm);
  --el-bg-color: var(--kb-bg-card);
}
```

- [x] **Step 2: 写 `apps/web/src/styles/base.css`（全文件）**

```css
/* 全局基线：重置、字体栈、滚动条、body 底色 */
*,
*::before,
*::after { box-sizing: border-box; }

html,
body { margin: 0; padding: 0; }

body {
  font-family: var(--kb-font-family);
  font-size: var(--kb-font-size-body);
  line-height: var(--kb-line-height);
  color: var(--kb-text-primary);
  background: var(--kb-bg-app);
  -webkit-font-smoothing: antialiased;
}

a { color: var(--kb-link); text-decoration: none; }

::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-thumb { background: var(--kb-border); border-radius: var(--kb-radius-full); }
::-webkit-scrollbar-thumb:hover { background: var(--kb-text-tertiary); }
::-webkit-scrollbar-track { background: transparent; }
```

- [x] **Step 3: 写 `apps/web/src/styles/element-overrides.css`（全文件）**

```css
/* Element Plus 观感覆盖：全局 .el-* 选择器只允许出现在本文件。
   main.ts 中本文件位于 element-plus/dist/index.css 之后，同特异性下后者被覆盖，不用 !important。 */

/* —— 侧栏菜单（配合 .kb-aside，见 components.css）—— */
.kb-aside .el-menu {
  --el-menu-bg-color: transparent;
  --el-menu-text-color: var(--kb-text-secondary);
  --el-menu-active-color: var(--kb-primary);
  --el-menu-hover-bg-color: var(--kb-primary-light-9);
  border-right: none;
}
.kb-aside .el-menu-item {
  display: flex;
  align-items: center;
  gap: var(--kb-space-2);
  height: 44px;
  line-height: 44px;
  margin: 2px 0;
  border-radius: var(--kb-radius-md);
}
.kb-aside .el-menu-item.is-active {
  background: var(--kb-primary-light-9);
  font-weight: 600;
}
.kb-aside .el-menu-item-group__title {
  padding: var(--kb-space-3) var(--kb-space-2) var(--kb-space-1);
  color: var(--kb-text-tertiary);
  font-size: var(--kb-font-size-minor);
  line-height: 1.4;
}

/* —— 表格：表头弱底 + 600 字重；.kb-card 包裹时去纵向边框与双线 —— */
.el-table {
  --el-table-header-bg-color: var(--kb-bg-muted);
  --el-table-row-hover-bg-color: var(--kb-bg-app);
  --el-table-border-color: var(--kb-border);
}
.el-table th.el-table__cell {
  font-weight: 600;
  color: var(--kb-text-secondary);
}
.kb-card > .el-table,
.kb-card .el-table { border-top: none; }
.kb-card .el-table .el-table__cell { border-right: none; }

/* —— 卡片与弹层圆角（尺寸/圆角变量已由 tokens.css 映射）—— */
.el-card { border-radius: var(--kb-radius-lg); border-color: var(--kb-border); }
.el-dialog { border-radius: var(--kb-radius-lg); }
.el-message-box { border-radius: var(--kb-radius-lg); }

/* —— 空状态统一留白 —— */
.el-empty { padding: var(--kb-space-8) var(--kb-space-4); }
```

- [x] **Step 4: 写 `apps/web/src/styles/components.css`（全文件）**

```css
/* 规范类（web-visual-system）：页面骨架与通用容器。
   视图私有的结构样式放各视图 scoped；这里只放「跨页面统一取值」的类。 */

/* —— 页面骨架：内容区统一 padding（el-main 的 padding 已清零，见 .kb-shell）—— */
.kb-page { padding: var(--kb-space-6); }
.kb-page--narrow { max-width: 1080px; }   /* 表单/文本页自选 */

/* —— 页头（配合 components/PageHeader.vue）—— */
.kb-page-header { display: flex; align-items: flex-start; gap: var(--kb-space-3); margin-bottom: var(--kb-space-4); }
.kb-page-header__main { min-width: 0; }
.kb-page-header__title { margin: 0; font-size: var(--kb-font-size-title); font-weight: var(--kb-font-weight-title); line-height: 1.4; }
.kb-page-header__desc { margin: var(--kb-space-1) 0 0; font-size: var(--kb-font-size-assist); color: var(--kb-text-tertiary); }
.kb-page-header__actions { margin-left: auto; display: flex; align-items: center; gap: var(--kb-space-2); flex-shrink: 0; flex-wrap: wrap; }

/* —— 卡片容器：列表 / 表单 / 详情分区统一容器 —— */
.kb-card {
  background: var(--kb-bg-card);
  border: 1px solid var(--kb-border);
  border-radius: var(--kb-radius-lg);
  box-shadow: var(--kb-shadow-sm);
  padding: var(--kb-space-5);
}

/* —— 筛选行 —— */
.kb-filters {
  display: flex;
  align-items: center;
  gap: var(--kb-space-2);
  flex-wrap: wrap;
  margin-bottom: var(--kb-space-3);
}

/* —— 布局壳（App.vue）：侧栏 232px、品牌区、菜单区可滚、底部用户区 —— */
.kb-shell { min-height: 100vh; }
.kb-shell .el-main { padding: 0; }   /* 内容区 padding 由各视图 .kb-page 自理，避免双重留白 */
.kb-aside {
  display: flex;
  flex-direction: column;
  background: var(--kb-bg-sidebar);
  border-right: 1px solid var(--kb-border);
}
.kb-brand {
  display: flex;
  align-items: center;
  gap: var(--kb-space-2);
  height: 64px;
  padding: 0 var(--kb-space-5);
  font-size: var(--kb-font-size-section);
  font-weight: var(--kb-font-weight-section);
  color: var(--kb-text-primary);
  border-bottom: 1px solid var(--kb-border);
  flex-shrink: 0;
}
.kb-brand__mark { color: var(--kb-primary); }
.kb-menu { flex: 1 1 auto; overflow-y: auto; padding: var(--kb-space-2); }
.kb-menu__label { flex: 1; }   /* 文字占满、角标靠右；badge 是独立元素不参与 index 匹配 */
.kb-aside-footer {
  display: flex;
  align-items: center;
  gap: var(--kb-space-2);
  padding: var(--kb-space-3) var(--kb-space-5);
  border-top: 1px solid var(--kb-border);
  flex-shrink: 0;
}
.kb-aside-footer__user {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--kb-space-2);
  font-size: var(--kb-font-size-assist);
  color: var(--kb-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

- [x] **Step 5: 写 `apps/web/src/styles/index.css` 并改 `main.ts`**

`apps/web/src/styles/index.css`（全文件）：

```css
/* 样式层入口。main.ts 在 element-plus/dist/index.css 之后引入本文件，
   后引入者胜 ⇒ 覆盖优先级由引入顺序保证，全站不用 !important。 */
@import './tokens.css';
@import './base.css';
@import './element-overrides.css';
@import './components.css';
```

`apps/web/src/main.ts` 在 `import 'element-plus/dist/index.css';` 之后**紧邻**追加一行（顺序不可颠倒）：

```ts
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import './styles/index.css';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { createApp } from 'vue';
import App from './App.vue';
import router from './router';

createApp(App).use(router).use(ElementPlus, { locale: zhCn }).mount('#app');
```

- [x] **Step 6: 验证构建与回归**

Run: `pnpm --filter @kb/web build`
Expected: `vue-tsc --noEmit` 与 `vite build` 均成功（styles 为纯 CSS，不影响类型）。

Run: `pnpm test:unit`
Expected: 全绿（本任务未改任何被断言的源码）。

- [x] **Step 7: Commit**

```bash
git add apps/web/src/styles/ apps/web/src/main.ts
git commit -m "feat(web): 设计令牌层与全局样式基座（tokens/base/overrides/components + main.ts 接入）"
```

---

## 阶段 2：布局壳重构 web-nav-shell（tasks.md 2.1 / 2.2 / 2.3，先 TDD nav.ts）

### Task 2: nav.ts 归一纯函数（TDD）

**Files:**
- Test: `apps/web/src/nav.spec.ts`（新建，本 change 唯一新增测试）
- Create: `apps/web/src/nav.ts`

**Interfaces:**
- Produces: `export function resolveActiveMenu(path: string): string`（Task 3 的 App.vue 消费）

- [x] **Step 1: 先写失败测试 `apps/web/src/nav.spec.ts`（全文件）**

```ts
import { describe, expect, it } from 'vitest';
import { resolveActiveMenu } from './nav';

/**
 * 侧栏菜单高亮归一（web-nav-shell）：动态路由归属入口菜单项。
 * 用例与设计文档 §6 的测试策略逐条对应。
 */
describe('resolveActiveMenu（侧栏菜单高亮归一）', () => {
  it('静态页原样返回（自身即菜单项）', () => {
    for (const p of ['/', '/search', '/qa', '/notifications', '/products', '/users']) {
      expect(resolveActiveMenu(p)).toBe(p);
    }
  });

  it('项目详情 / 浏览 / 历史 / diff 归属「项目」菜单（/）', () => {
    expect(resolveActiveMenu('/projects/123')).toBe('/');
    expect(resolveActiveMenu('/browse/a/b/c')).toBe('/');
    expect(resolveActiveMenu('/history/x/y')).toBe('/');
    expect(resolveActiveMenu('/diff/x/y')).toBe('/');
  });

  it('评审详情归属「评审」菜单', () => {
    expect(resolveActiveMenu('/reviews/45')).toBe('/reviews');
  });

  it('/settings/subscriptions 优先于 /settings 前缀（最长前缀优先）', () => {
    expect(resolveActiveMenu('/settings/subscriptions')).toBe('/settings/subscriptions');
    expect(resolveActiveMenu('/settings')).toBe('/settings');
  });

  it('未知路径原样返回', () => {
    expect(resolveActiveMenu('/xyz')).toBe('/xyz');
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run apps/web/src/nav.spec.ts`
Expected: FAIL，错误为找不到模块 `./nav`（`Failed to resolve import` / `Cannot find module`）。

- [x] **Step 3: 写最小实现 `apps/web/src/nav.ts`（全文件）**

```ts
/** 侧栏菜单当前项归一（web-nav-shell）：最长前缀优先的映射表（顺序即优先级）。 */
const PREFIX_MAP: Array<[prefix: string, menu: string]> = [
  ['/settings/subscriptions', '/settings/subscriptions'],
  ['/settings', '/settings'],
  ['/projects', '/'], ['/browse', '/'], ['/history', '/'], ['/diff', '/'],
  ['/reviews', '/reviews'],
];

/**
 * 路由 path → 应高亮的菜单项 index。
 * 命中前缀返回归属菜单项；未命中（/、/search、/qa、/notifications、/products、/users）返回 path 原样自高亮。
 * 匹配带边界：path 等于 prefix 或以 `prefix + '/'` 开头才算命中。
 */
export function resolveActiveMenu(path: string): string {
  for (const [prefix, menu] of PREFIX_MAP) {
    if (path === prefix || path.startsWith(prefix + '/')) return menu;
  }
  return path;
}
```

- [x] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run apps/web/src/nav.spec.ts`
Expected: PASS（5 个用例全绿）。

- [x] **Step 5: Commit（nav.ts）**

```bash
git add apps/web/src/nav.ts apps/web/src/nav.spec.ts
git commit -m "feat(web): nav.ts 菜单高亮归一纯函数（TDD，最长前缀优先）"
```

### Task 3: App.vue 布局壳重写 + auth-state 扩展 + 三处源码断言迁移

**Files:**
- Modify: `apps/web/src/App.vue`（整体重写）
- Modify: `apps/web/src/auth-state.ts`
- Modify: `apps/web/src/views/notifications-wiring.spec.ts`（App.vue 断言迁移，2 处）
- Modify: `apps/web/src/qa-wiring.spec.ts`（App.vue 断言迁移，1 处）

**Interfaces:**
- Consumes: `resolveActiveMenu(path: string): string`（Task 2）；样式类 `.kb-shell/.kb-aside/.kb-brand/.kb-menu/.kb-menu__label/.kb-aside-footer`（Task 1）
- Produces: `authState.username: string`（侧栏底栏显示用户名；`/auth/me` 实际返回 `{ id, username, role }`）

**必保断言（重写后必须仍命中，不许迁移）：**
- `notifications-wiring.spec.ts`：`appSrc` 含 `<el-badge`、`unreadOnly`、`unread`
- `review-detail-wiring.spec.ts`：`appSrc` 匹配 `/<keep-alive[^>]*:include="\['ReviewListView'\]"/`
- `data-test="nav-unread"` 原样保留在 el-badge 上

- [x] **Step 1: 扩展 `auth-state.ts` 缓存 username**

```ts
import { api } from './api';

/** 轻量登录态缓存（M-7）：路由守卫与导航共用，避免每个组件重复请求 /auth/me */
export const authState = { role: '' as string, username: '' as string, loaded: false };

export async function ensureAuthState(): Promise<void> {
  if (!authState.loaded) {
    try {
      const me = (await api.get('/auth/me')).data as { role?: string; username?: string };
      authState.role = me.role ?? '';
      authState.username = me.username ?? '';
    } catch {
      authState.role = '';
      authState.username = '';
    }
    authState.loaded = true;
  }
}

export function resetAuthState(): void {
  authState.role = '';
  authState.username = '';
  authState.loaded = false;
}
```

- [x] **Step 2: 重写 `App.vue`（全文件替换）**

```vue
<template>
  <el-container class="kb-shell">
    <el-aside v-if="showShell" class="kb-aside" width="232px">
      <div class="kb-brand"><span class="kb-brand__mark">◆</span><span>产品代码知识库</span></div>
      <el-menu router :default-active="activeMenu" class="kb-menu">
        <el-menu-item-group title="总览">
          <el-menu-item index="/">项目</el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group title="知识库">
          <el-menu-item index="/search">检索</el-menu-item>
          <el-menu-item index="/qa">问答</el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group title="协作">
          <el-menu-item index="/reviews">评审</el-menu-item>
          <el-menu-item index="/notifications">
            <span class="kb-menu__label">通知</span>
            <!-- 未读角标：与通知中心列表同源（服务端 unread 是全量未读数，不随 unreadOnly 筛选变） -->
            <el-badge :value="unread" :hidden="!unread" :max="99" data-test="nav-unread" />
          </el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group title="设置">
          <el-menu-item index="/settings/subscriptions">订阅设置</el-menu-item>
          <el-menu-item index="/settings">个人设置</el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group v-if="isAdmin" title="管理">
          <el-menu-item index="/products">产品管理</el-menu-item>
          <el-menu-item index="/users">用户管理</el-menu-item>
        </el-menu-item-group>
      </el-menu>
      <div class="kb-aside-footer">
        <span class="kb-aside-footer__user">
          {{ username }}
          <el-tag size="small" :type="isAdmin ? 'danger' : 'info'">{{ isAdmin ? '管理员' : '用户' }}</el-tag>
        </span>
        <el-button link @click="logout">退出</el-button>
      </div>
    </el-aside>
    <el-container>
      <el-main>
        <!-- 只缓存评审列表：从评审详情返回时保留页码/过滤条件（滚动还原由 router 的
             scrollBehavior savedPosition 负责）。其余视图（Browse/Search 等重状态页）不缓存。
             include 按组件名匹配，ReviewListView 用 defineOptions 显式命名。 -->
        <router-view v-slot="{ Component }">
          <keep-alive :include="['ReviewListView']">
            <component :is="Component" />
          </keep-alive>
        </router-view>
      </el-main>
    </el-container>
  </el-container>
</template>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, fetchNotifications } from './api';
import { authState, ensureAuthState } from './auth-state';
import { resolveActiveMenu } from './nav';

const route = useRoute();
const router = useRouter();
/** 登录页脱离壳层：整个侧栏不渲染（原 showNav 的语义扩展，web-nav-shell spec「登录页无导航」） */
const showShell = computed(() => route.path !== '/login');
const isAdmin = ref(false);
const username = ref('');
const unread = ref(0);
/** 菜单当前项：动态路由归一到入口菜单（nav.ts 纯函数，单测见 nav.spec.ts）；EP menu 对 default-active 响应式更新 */
const activeMenu = computed(() => resolveActiveMenu(route.path));

watchEffect(() => {
  if (route.path !== '/login') void ensureAuthState().then(() => {
    isAdmin.value = authState.role === 'admin';
    username.value = authState.username;
  });
});

/**
 * 未读角标取数：**每次路由变化拉一次**，不做轮询（简报口径）。
 *
 * 只发 `pageSize=1` 的最小请求——角标只需要 `unread` 字段，拉默认 20 条纯属浪费。
 * 失败静默（角标是弱语义，取不到就不显示，不能因为通知服务抖动而在导航上弹错）。
 */
watchEffect(() => {
  if (route.path === '/login') return;
  void fetchNotifications({ page: 1, pageSize: 1, unreadOnly: true })
    .then((r) => { unread.value = r.unread; })
    .catch(() => { unread.value = 0; });
});

async function logout() {
  await api.post('/auth/logout');
  router.push('/login');
}
</script>
```

要点：`router-link` 全部由 `el-menu` router 模式 `index=path` 取代；`isAdmin` 驱动管理分组 `v-if`；退出按钮移至侧栏底栏；取数/守卫逻辑逐行原样迁移。

- [x] **Step 3: 迁移两份 spec 中绑定旧 `to=` 导航形态的断言（只换选择器形态，不改意图）**

`apps/web/src/views/notifications-wiring.spec.ts` 中该用例改为：

```ts
  it('导航挂两条新路由（订阅设置与通知），通知带 el-badge 角标', () => {
    expect(appSrc).toMatch(/<el-badge\b/);
    // 布局壳改 el-menu router 模式后，路由入口由 to= 迁为 index=（意图不变：菜单挂这两条路由）
    expect(appSrc).toMatch(/index="\/notifications"/);
    expect(appSrc).toMatch(/index="\/settings\/subscriptions"/);
  });
```

`apps/web/src/qa-wiring.spec.ts` 中该用例改为：

```ts
  it('导航挂「问答」入口（App.vue）', () => {
    expect(appSrc).toMatch(/index="\/qa"/);
  });
```

- [x] **Step 4: 跑受影响的三个 spec + nav.spec**

Run: `pnpm vitest run apps/web/src/nav.spec.ts apps/web/src/views/notifications-wiring.spec.ts apps/web/src/qa-wiring.spec.ts apps/web/src/views/review-detail-wiring.spec.ts`
Expected: 全 PASS（`review-detail-wiring` 的 keep-alive 断言在重写后的 App.vue 上原样命中）。

- [x] **Step 5: 全量回归 + 构建**

Run: `pnpm test:unit`
Expected: 全绿。

Run: `pnpm --filter @kb/web build`
Expected: 成功。

- [x] **Step 6: Commit**

```bash
git add apps/web/src/App.vue apps/web/src/auth-state.ts apps/web/src/views/notifications-wiring.spec.ts apps/web/src/qa-wiring.spec.ts
git commit -m "feat(web): 布局壳重构——el-aside 固定侧栏 + el-menu 分组导航 + 登录页脱壳，断言迁至 index= 形态"
```

---

## 阶段 3：功能页美化（tasks.md 3.1–3.4）

> 通用改法（每个视图任务都适用，不再逐任务重复）：根节点改 `<div class="kb-page">`（表单/文本页可加 `kb-page--narrow`）；手写 `.head` 换 `<PageHeader>`；筛选行换 `.kb-filters`；列表/表单/详情区块包 `.kb-card`；该文件全部硬编码色值按「令牌映射表」替换；静态 `style="..."` 全部迁 scoped 类。**只动模板结构与样式，不动 script 逻辑与 data-test。**

### Task 4: PageHeader 轻组件

**Files:**
- Create: `apps/web/src/components/PageHeader.vue`

**Interfaces:**
- Produces: props `title: string`（必填）、`description?: string`；具名 slot `actions`（右侧操作区）。后续 14 个视图任务消费。

- [x] **Step 1: 写 `apps/web/src/components/PageHeader.vue`（全文件）**

```vue
<template>
  <header class="kb-page-header">
    <div class="kb-page-header__main">
      <h2 class="kb-page-header__title">{{ title }}</h2>
      <p v-if="description" class="kb-page-header__desc">{{ description }}</p>
    </div>
    <div v-if="$slots.actions" class="kb-page-header__actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<script setup lang="ts">
/** 统一页头（web-visual-system）：标题 + 可选描述 + 右侧操作区，替换各视图手写的 .head。视觉类在 components.css。 */
defineProps<{ title: string; description?: string }>();
</script>
```

- [x] **Step 2: 类型防线验证**

Run: `pnpm --filter @kb/web build`
Expected: 成功（vue-tsc 校验 props 类型完整）。

- [x] **Step 3: Commit（PageHeader）**

```bash
git add apps/web/src/components/PageHeader.vue
git commit -m "feat(web): PageHeader 统一页头轻组件"
```

### Task 5: ProjectListView 产品分组卡片化（tasks.md 3.1）

**Files:**
- Modify: `apps/web/src/views/ProjectListView.vue`

**必保断言（project-entry-wiring.spec.ts，模板逐字命中，一个字符都不能动）：**
- `<el-table-column label="操作" width="220">`
- `<el-button v-if="isAdmin" size="small" @click="trigger(row, 'import')">导入</el-button>`
- `<el-button size="small" @click="trigger(row, 'sync')">同步</el-button>`
- `<el-button size="small" text type="primary" @click="router.push(`/projects/${row.id}`)">详情</el-button>`
- 反向断言：不得出现 `<el-table-column v-if="isAdmin" label="操作"` 与 `<template v-if="isAdmin">`

- [x] **Step 1: 重构模板**——根改 `.kb-page`，加 PageHeader，产品分组改卡片；表格列定义逐字保留（尤其操作列）：

```vue
<template>
  <div class="kb-page">
    <PageHeader title="项目" />
    <section v-for="g in groups" :key="g.product.slug" class="kb-card group">
      <div class="group-head">
        <h3 class="group-title">{{ g.product.name }}</h3>
        <span class="slug">{{ g.product.slug }}</span>
      </div>
      <el-table :data="g.projects" size="small">
        <!-- 六个数据列与「操作」列（含列内注释）逐字保留：slug / SVN 状态(StatusBadge) / 索引(StatusBadge)
             / revision / 失败原因(show-overflow-tooltip) / 凭据 / 操作(width=220，正则钉死) -->
      </el-table>
    </section>
    <el-empty v-if="!groups.length" description="暂无项目" />
  </div>
</template>
```

（该页现状模板就是「分组 div + h3 + 表格」三件套，无分页/错误条/样式块；空态为本任务新增。原 `v-for` 容器上的 `style="margin-bottom: 28px"` 与 `<small style="color: #999">` 一并移除；script 一字不动。）

- [x] **Step 2: 更新 scoped 样式**（原文件无 style 块则新增；色值/间距全部令牌化）：

```css
.group { margin-bottom: var(--kb-space-6); }
.group-head { display: flex; align-items: baseline; gap: var(--kb-space-2); margin-bottom: var(--kb-space-3); }
.group-title { margin: 0; font-size: var(--kb-font-size-section); font-weight: var(--kb-font-weight-section); }
.slug { font-size: var(--kb-font-size-minor); color: var(--kb-text-tertiary); }
```

- [x] **Step 3: script 引入 PageHeader**

```ts
import PageHeader from '../components/PageHeader.vue';
```

- [x] **Step 4: 验证（项目列表页）**

Run: `pnpm vitest run apps/web/src/views/project-entry-wiring.spec.ts && pnpm --filter @kb/web build`
Expected: spec PASS（操作列四条正则原样命中）；build 成功。

- [x] **Step 5: Commit（项目列表页）**

```bash
git add apps/web/src/views/ProjectListView.vue
git commit -m "style(web): 项目列表页——产品分组卡片化 + 统一页头"
```

### Task 6: ReviewListView / NotificationsView / SubscriptionsView（tasks.md 3.2）

**Files:**
- Modify: `apps/web/src/views/ReviewListView.vue`
- Modify: `apps/web/src/views/NotificationsView.vue`
- Modify: `apps/web/src/views/SubscriptionsView.vue`

**必保断言：**
- ReviewListView（review-detail-wiring）：`defineOptions({ name: 'ReviewListView'` 与 `onActivated` 原样；`data-test="mine"`、`data-test="reviews"` 保留。
- NotificationsView（notifications-wiring + notification-open-wiring，全在 script）：`fetchNotifications(`/`markNotificationRead(`/`markAllNotificationsRead(`、`router.push|router-link`、`alert`、`readAt`、`.then(() => syncRowRead(`、`applyRowRead`/`countUnread`、`function open(n: NotificationView): void {` 内 `if (n.readAt) return;`、`unread: countUnread(items)`、`badgeUnread.value = page.value.unread`；`data-test="unread-only"`、`note-${n.id}` 保留。
- SubscriptionsView（notifications-wiring）：六个取数函数调用名、`wecom/dingtalk/email`、`maskedAddress`、不出现 `config_enc/config_iv/config_tag`；`data-test="sub-project"/"sub-pattern"/"pref-…"/"pref-masked-…"/"subs"` 保留。

- [x] **Step 1: ReviewListView**——`.head`（h2 + flex 占位 + mine 开关）换 PageHeader（开关进 actions slot）；`.filters` 换 `.kb-filters`（两个 select 的 `style="width: 220px/160px"` 迁 scoped 类 `.f-project { width: 220px; }`、`.f-status { width: 160px; }`）；错误 alert 的 `style="margin-top: 6px"` 与表格 `style="margin-top: 10px"`、分页 `style="margin-top: 10px"` 分别迁 `.alert-gap { margin-top: var(--kb-space-2); }`、表格包 `.kb-card` 后由卡片自带留白、分页迁 `.pager { margin-top: var(--kb-space-3); justify-content: flex-end; }`。h2 的 `style="margin: 0"`、flex 占位 `<span style="flex: 1"></span>` 随 `.head` 一并删除。scoped 里删除 `.head`/`.filters` 旧规则。

新头部：

```vue
<PageHeader title="评审">
  <template #actions>
    <el-switch v-model="mine" data-test="mine" active-text="待我评审" @change="reload" />
  </template>
</PageHeader>
```

- [x] **Step 2: NotificationsView**——同样换 PageHeader（actions：`unread-only` 开关 + 全部已读按钮）；列表包 `.kb-card`；scoped 色值按映射表替换：`.item` 的 `#f0f0f0`→`var(--kb-border)`、`#fafafa`→`var(--kb-bg-subtle)`、`.unread` 的 `#f5f9ff`→`var(--kb-primary-light-9)` 与 `#409eff`→`var(--kb-primary)`、`.alert` 的 `#f56c6c`→`var(--el-color-danger)`、`.body` 的 `#606266`→`var(--kb-text-secondary)`、`.link` 的 `#409eff`→`var(--kb-primary)`、`.time` 的 `#909399`→`var(--kb-text-tertiary)`；头部 `<span style="flex: 1">` 与 alert/pagination 的 margin-top 内联全部迁 scoped 类（同 Step 1 命名）。script 一字不动。

- [x] **Step 3: SubscriptionsView**——h2 换 `<PageHeader title="订阅设置" />`；三张 `el-card`（`style="margin-top: 12px/16px"` + `shadow="never"`）替换为 `.kb-card` 分区块（`el-card` 的 `#header` 插槽标题改为区块内 `<h4 class="kb-section-title">`，该类加进 components.css 备用——若无则直接用 scoped `.section-title { margin: 0 0 var(--kb-space-3); font-size: var(--kb-font-size-section); font-weight: var(--kb-font-weight-section); }`）；select/input 定宽 `260px/420px/320px` 迁 scoped 类 `.f-project { width: 260px; }`、`.f-pattern { width: 420px; max-width: 100%; }`、`.f-pref { width: 320px; }`；scoped 色值 `#606266`/`#909399` 按映射表替换；`data-test` 全保留；script 不动。

- [x] **Step 4: 验证（三视图）**

Run: `pnpm vitest run apps/web/src/views/review-detail-wiring.spec.ts apps/web/src/views/review-view-model.spec.ts apps/web/src/views/notifications-wiring.spec.ts apps/web/src/views/notification-open-wiring.spec.ts apps/web/src/views/notification-list.spec.ts && pnpm --filter @kb/web build`
Expected: 全 PASS；build 成功。

- [x] **Step 5: Commit（评审/通知/订阅）**

```bash
git add apps/web/src/views/ReviewListView.vue apps/web/src/views/NotificationsView.vue apps/web/src/views/SubscriptionsView.vue
git commit -m "style(web): 评审/通知/订阅三页统一页头卡片筛选规范"
```

### Task 7: ProductManageView / UserManageView / SettingsView（tasks.md 3.3）

**Files:**
- Modify: `apps/web/src/views/ProductManageView.vue`
- Modify: `apps/web/src/views/UserManageView.vue`
- Modify: `apps/web/src/views/SettingsView.vue`

**必保断言：**
- SettingsView（qa-wiring 不涉及；无模板正则，但 `data-test="create-token"/"token-${t.id}"/"revoke-${t.id}"/"token-dialog"/"token-plain"/"copy-token"/"close-dialog"` 全保留）。
- UserManageView：`style="width: 160px"` 的角色 select 在 dialog 内，迁 scoped；`data-test` 无（该页无钩子），script 校验函数不动。

- [x] **Step 1: ProductManageView**——根布局 `style="display:flex; gap:32px; flex-wrap:wrap"` 迁 scoped `.manage-cols { display: flex; gap: var(--kb-space-7); flex-wrap: wrap; }`；两列容器 `style="flex:1; min-width:380px"` 迁 `.col { flex: 1; min-width: 380px; }`；每列包 `.kb-card`；`<h3>产品</h3>`/`<h3>用户</h3>` 换 `.section-title`（scoped 同 Task 6 Step 3 定义）；页首加 `<PageHeader title="产品管理" />`；inline 表单 `style="margin-top: 16px"` 迁 `.form-gap { margin-top: var(--kb-space-4); }`；script 与 `ProjectFormDialog` 用法不动。

- [x] **Step 2: UserManageView**——`.head`（h3 + 搜索框 + flex 占位 + 添加按钮）换 PageHeader：搜索框移出页头、与表格之间形成 `.kb-filters` 行（`style="width: 220px"` 迁 `.f-search { width: 220px; }`），「添加用户」按钮进 actions slot：

```vue
<PageHeader title="用户管理">
  <template #actions>
    <el-button type="primary" @click="openCreate">添加用户</el-button>
  </template>
</PageHeader>
<div class="kb-filters">
  <el-input v-model="q" placeholder="按用户名搜索" clearable class="f-search" @input="debouncedLoad" />
</div>
```

表格 `style="margin-top: 12px"` 移除、表格包 `.kb-card`；info alert 的 `style="margin-bottom: 10px"` 迁 scoped；dialog 内 select 定宽迁 scoped 类。scoped 的 `.head` 规则删除。

- [x] **Step 3: SettingsView**——`.head` 换 PageHeader（`create-token` 按钮进 actions）；令牌列表包 `.kb-card`；scoped 色值：`.item` 的 `#f0f0f0`→`var(--kb-border)`、`.time` 的 `#909399`→`var(--kb-text-tertiary)`、`.token-plain` 的 `#f5f7fa`→`var(--kb-bg-subtle)` 与 `border-radius: 4px`→`var(--kb-radius-sm)`；行内 `<span style="flex: 1">` 迁 `.spacer { flex: 1; }` scoped 类；alert 与 dialog 内的 margin 内联迁 scoped；`data-test` 全保留、script 不动。

- [x] **Step 4: 验证（管理三视图）**

Run: `pnpm --filter @kb/web build`
Expected: 成功。（这三个视图没有专属 wiring spec——构建期 vue-tsc 是其模板/props 唯一自动化防线；全量测试在 Task 16 收口，`data-test` 保真由本任务步骤约束。）

- [x] **Step 5: Commit（产品/用户/设置）**

```bash
git add apps/web/src/views/ProductManageView.vue apps/web/src/views/UserManageView.vue apps/web/src/views/SettingsView.vue
git commit -m "style(web): 产品/用户/设置三页统一页头卡片表单规范"
```

### Task 8: SearchView / QaView（tasks.md 3.4）

**Files:**
- Modify: `apps/web/src/views/SearchView.vue`
- Modify: `apps/web/src/views/QaView.vue`

**必保断言（qa-wiring.spec.ts，QaView 模板正则）：**
- `<router-link` 带 `:to="c.url"`、`:to="h.url"`（两条引用/降级链接原样保留）
- 模板含 `degraded`、`cached`、`notices`、`cursor` 或 `光标`、`keydown.enter`（大小写不敏感）、`:disabled="…streaming…"`
- `data-test="qa-project"/"qa-new-session"/"qa-session-…"/"qa-flow"/"qa-answer-…"/"qa-input"/"qa-send"` 全保留
- script 的 view-model import（createTurn/applyEvent/displayTitle）不动

- [x] **Step 1: SearchView**——h2 换 `<PageHeader title="代码检索" />`；检索控件行 `style="display:flex; gap:12px; …"` 换 `.kb-filters`（select `width:240px` 迁 `.f-project`、input `width:320px` 迁 `.f-query`）；tabs 的 `style="margin-top: 8px"` 迁 `.tabs-gap { margin-top: var(--kb-space-2); }`；结果 `ul.hits` 包 `.kb-card`；scoped 色值：`.hits li` 的 `#f0f0f0`→`var(--kb-border)`、`.loc` 的 `#888`→`var(--kb-text-tertiary)`、`.name` 链接色→`var(--kb-link)`、`border-radius: 4px`→`var(--kb-radius-sm)`；空态 `el-empty` 保留（置卡片内居中：包一层 `.kb-card`）。

- [x] **Step 2: QaView**——页首加 `<PageHeader title="问答" />`（在 `.qa` 布局之上，根改两段结构：`.kb-page` 包 PageHeader + `.qa` 主体）；侧栏会话面板与对话主区分别包 `.kb-card`；侧栏顶部 select 的 `style="width: 100%"` 迁 `.side :deep(.el-select) { width: 100%; }` 或作用于根的 scoped 类；「新建会话」按钮 `style="width: 100%; margin-top: 8px"` 迁 `.new-session { width: 100%; margin-top: var(--kb-space-2); }`；scoped 色值按映射表：`.session:hover` 的 `#f5f7fa`→`var(--kb-bg-subtle)`、`.session.active` 的 `#ecf5ff`→`var(--kb-primary-light-9)`、`.bubble` 的 `#ecf5ff`→`var(--kb-primary-light-9)` 与 `border-radius: 10px…`→`var(--kb-radius-md) var(--kb-radius-md) var(--kb-radius-sm) var(--kb-radius-md)`、`.cursor` 的 `#409eff`→`var(--kb-primary)`、`.citations .cap` 的 `#909399`→`var(--kb-text-tertiary)`、`.note.el-alert--info` 的 `--el-alert-bg-color: #f4f4f5`→`var(--kb-bg-subtle)`、`.input-row` 的 `#f0f0f0`→`var(--kb-border)`。引用链接两条 `router-link` 与流式要素逐字保留。

- [x] **Step 3: 验证（检索/问答）**

Run: `pnpm vitest run apps/web/src/qa-wiring.spec.ts apps/web/src/views/qa-view-model.spec.ts && pnpm --filter @kb/web build`
Expected: PASS；build 成功。

- [x] **Step 4: Commit（检索/问答）**

```bash
git add apps/web/src/views/SearchView.vue apps/web/src/views/QaView.vue
git commit -m "style(web): 检索/问答页按新规范美化（结果区、会话列表、气泡）"
```

---

## 阶段 4：详情与复杂页美化 + 通用组件 + 登录页（tasks.md 4.1–4.5）

### Task 9: ProjectDetailView（tasks.md 4.1）

**Files:**
- Modify: `apps/web/src/views/ProjectDetailView.vue`

**必保断言（project-browse-wiring + project-reviewer-settings-wiring，多为 script/模板混合）：**
- 模板：`v-if="canManage" class="ai-settings"`（**类名 `ai-settings` 不可改**）、`<ProjectFileTree` 带 `:project-id="p.id"`、`<SyncEventTimeline`、`trigger('sync')`、`评审人设置` 文案、`个提交`、`← 项目首页` 若有
- script：`page: 1, pageSize: 1` 取最新提交、`page.items[0]`、`historyUrl`、模板内 `/history/${p.value?.productSlug`、`svnUrl`、`workdir`、`updateProjectDefaultReviewers(Number(id)`、`getReviewRoutes(Number(id))`、`putReviewRoutes(Number(id)`、`searchAccessUsers`、`response?.data?.message`

- [x] **Step 1: 页头与分区卡片化**——`.head`（h2 + 两个 tag + 两个 StatusBadge）换 PageHeader，tag 与徽章进 actions：

```vue
<PageHeader :title="p.name">
  <template #actions>
    <el-tag>{{ p.productSlug }} / {{ p.slug }}</el-tag>
    <StatusBadge :status="p.status" />
    <StatusBadge :status="p.indexStatus" />
  </template>
</PageHeader>
```

`.repo-layout` 左右分栏保留；左列 `.repo-main`（最新提交行 + 文件树）与右列 `.repo-side`（项目资料 descriptions、`canManage` 管理操作、同步时间线）各自包 `.kb-card`（右列可拆多张卡片：项目资料一张、管理区一张、`SyncEventTimeline` 一张）。`.head` 的 `style="margin: 0"` 随替换消失；`style="margin-top: 12px"`（errorMsg alert、canManage 区、el-collapse）迁 scoped `.gap { margin-top: var(--kb-space-3); }`；`style="display:flex; flex-wrap:wrap; gap:6px"` 迁 `.chip-row`；`style="margin-top: 6px/4px/8px"` 的 ai-settings 内行迁 `.row-gap-sm/.row-gap-xs`；select/input 定宽 `170px/200px/220px/90px` 迁 scoped 类。

- [x] **Step 2: scoped 样式令牌化**（对 `<style scoped>` 中含色值的行逐行替换）：
  - `.latest-commit`：`border: 1px solid #eee`→`var(--kb-border)`；`border-radius: 4px 4px 0 0`→`var(--kb-radius-lg) var(--kb-radius-lg) 0 0`；`background: #f7f8fa`→`var(--kb-bg-subtle)`
  - `.latest-commit .msg`：`color: #57606a`→`var(--kb-text-secondary)`；`:hover` 的 `#0969da`→`var(--kb-link)`
  - `.commits-link`：`#0969da`→`var(--kb-link)`
  - `.ai-settings`：`border: 1px solid #eee`→`var(--kb-border)`；`border-radius: 4px`→`var(--kb-radius-sm)`；`background: #f7f8fa`→`var(--kb-bg-subtle)`（保留 class 名与 `v-if="canManage"` 绑定不动）
  - `.ai-settings-title` / `.ai-bar-label` / `.anchor-hint`：`#57606a`→`var(--kb-text-secondary)`
  - `.ai-settings .loc`：`#999`→`var(--kb-text-tertiary)`
  - `.tree-box`：`#eee`→`var(--kb-border)`；`border-radius: 0 0 4px 4px`→`0 0 var(--kb-radius-lg) var(--kb-radius-lg)`

- [x] **Step 3: 验证**

Run: `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts apps/web/src/views/project-reviewer-settings-wiring.spec.ts && pnpm --filter @kb/web build`
Expected: 全 PASS；build 成功。

- [x] **Step 4: Commit**

```bash
git add apps/web/src/views/ProjectDetailView.vue
git commit -m "style(web): 项目详情页——页头 + 分区卡片 + 令牌化"
```

### Task 10: ReviewDetailView 及子面板（tasks.md 4.2）

**Files:**
- Modify: `apps/web/src/views/ReviewDetailView.vue`
- Modify: `apps/web/src/components/ReviewFilesPanel.vue`
- Modify: `apps/web/src/components/ReviewCommentList.vue`

**必保断言：**
- ReviewDetailView（review-detail-wiring）：`@click="goBack"`、`router.back()`、`router.push('/reviews')`
- ReviewFilesPanel（project-browse-wiring）：`<TreeIcon kind="dir" />`、`<TreeIcon kind="file" />` 逐字保留；文件树缩进动态内联 `:style="{ paddingLeft: 8 + row.depth * 14 + 'px' }"` **保留并加注释**（布局语义、无令牌可表达）
- ReviewCommentList：`style="width: 100%"`（路径输入）与 `style="width: 110px"`（行号输入）迁 scoped

- [x] **Step 1: ReviewDetailView**——`.head`（返回按钮 + h2 + revision/状态 tag + 表态按钮组/原因）换 PageHeader：返回按钮与 tag 进 actions（返回按钮放 actions 首位）：

```vue
<PageHeader title="评审详情">
  <template #actions>
    <el-button link @click="goBack">← 返回</el-button>
    <template v-if="detail">
      <el-tag>{{ detail.review.revision }}</el-tag>
      <el-tag :type="STATUS_TAG[detail.review.status] ?? 'info'">{{ statusLabel(detail.review.status) }}</el-tag>
    </template>
    <!-- 客户端显隐只是体验（原注释整段保留） -->
    <template v-if="detail && vote.canVote">
      <el-button type="success" :loading="voting" @click="doVote('approved')">通过</el-button>
      <el-button type="danger" :loading="voting" @click="doVote('rejected')">驳回</el-button>
    </template>
    <span v-else-if="detail && !vote.canVote && vote.reason" class="loc">{{ vote.reason }}</span>
  </template>
</PageHeader>
```

左右分栏（文件清单 + 评论区）保留并各自包 `.kb-card`；`.head` 内 `<span style="flex: 1">` 删除；opError alert 的 `style="margin-top: 6px"` 迁 scoped；scoped 色值：`.section-title`/`.ai-bar-label`/`.anchor-hint` 的 `#57606a`→`var(--kb-text-secondary)`、ai 条 `border: 1px solid #eee`→`var(--kb-border)`、`border-radius: 4px`→`var(--kb-radius-sm)`、`background: #f7f8fa`→`var(--kb-bg-subtle)`、`.loc` 的 `#999`→`var(--kb-text-tertiary)`、`.composer` 的 `#dcdfe6`→`var(--kb-border)`。

- [x] **Step 2: ReviewFilesPanel**——scoped 色值按映射表：`.sum`/`.dirname` 的 `#57606a`→`var(--kb-text-secondary)`、`.add` 的 `#1a7f37`→`var(--kb-success-text)`、`.del` 的 `#cf222e`→`var(--kb-danger-text)`、`.rfp-list` 的 `#eee`→`var(--kb-border)` 与 `border-radius: 4px`→`var(--kb-radius-sm)`、行 `#f2f3f5`→`var(--kb-border)`、`.rfp-row:hover` 的 `#f7f8fa`→`var(--kb-bg-subtle)`、`.rfp-row.active` 的 `#eaf3ff`→`var(--kb-primary-light-9)`、`.twist` 的 `#6e7781`→`var(--kb-text-secondary)`、`.badge` 的 `#9a6700`/`#fff8c5`→`var(--kb-hl-text)`/`var(--kb-hl-bg)`、`.browse` 的 `#0969da`→`var(--kb-link)`、`.rfp-none`/`.rfp-more` 的 `#aaa`→`var(--kb-text-tertiary)`；超限提示 alert 的 `style="margin-bottom: 6px"` 迁 scoped。两处 TreeIcon 与缩进 `:style` 逐字保留（`:style` 上方加注释 `<!-- 文件树缩进：随深度动态计算的布局值，无令牌可表达，允许的内联豁免 -->`）。

- [x] **Step 3: ReviewCommentList**——两个输入框定宽迁 scoped 类；scoped 色值：`.group`/`.form`/`.item`/`.anchor-row` 的 `#eee`→`var(--kb-border)`、`border-radius: 4px`→`var(--kb-radius-sm)`、`.hint`/`.time`/`.anchor` 的 `#999`/`#57606a`→`var(--kb-text-tertiary)`/`var(--kb-text-secondary)`、`.none` 的 `#aaa`→`var(--kb-text-tertiary)`、`.item.ai` 的 `#e6a23c`→`var(--el-color-warning)`。

- [x] **Step 4: 验证（评审详情页）**

Run: `pnpm vitest run apps/web/src/views/review-detail-wiring.spec.ts apps/web/src/views/project-browse-wiring.spec.ts && pnpm --filter @kb/web build`
Expected: 全 PASS；build 成功。

- [x] **Step 5: Commit（评审详情页）**

```bash
git add apps/web/src/views/ReviewDetailView.vue apps/web/src/components/ReviewFilesPanel.vue apps/web/src/components/ReviewCommentList.vue
git commit -m "style(web): 评审详情左右分栏与子面板视觉统一"
```

### Task 11: TreeIcon + ProjectFileTree + BrowseView（tasks.md 4.3 前半）

**Files:**
- Modify: `apps/web/src/components/TreeIcon.vue`
- Modify: `apps/web/src/components/ProjectFileTree.vue`
- Modify: `apps/web/src/views/BrowseView.vue`
- Modify: `apps/web/src/views/project-browse-wiring.spec.ts`（TreeIcon 色值断言迁移，2 处）

**必保断言：**
- TreeIcon（project-browse-wiring）：`kind === 'dir'` 模板 + 两条 fill 规则（本任务**迁移断言**，见 Step 1）
- ProjectFileTree（project-browse-wiring）：`/tree``、`/browse/${props.productSlug}/${props.projectSlug}/${data.path}`、`data.leaf ? 'file' : 'dir'`
- BrowseView（project-browse-wiring）：`import ProjectFileTree from '../components/ProjectFileTree.vue'`、`<ProjectFileTree`、**不得出现** `function loadNode` / `function onNodeClick`、`>History</el-button>`、`function goHistory`、`query: { path: routePath() }`、`← 项目首页`、以及 CSS 钉死：`.pane` 规则内 `max-height: 70vh; …overflow-y: auto`（顺序不可倒）、`.file-head` 规则内 `position: sticky; top: 0`

- [x] **Step 1: TreeIcon 色值令牌化 + 迁移断言**

`TreeIcon.vue` 的 scoped 改为：

```css
.tree-icon { flex-shrink: 0; }
/* GitHub 亮色主题配色：目录蓝、文件灰；取值收敛在 tokens.css（--kb-icon-dir/--kb-icon-file） */
.tree-icon.dir { fill: var(--kb-icon-dir); }
.tree-icon.file { fill: var(--kb-icon-file); }
```

`project-browse-wiring.spec.ts` 中 TreeIcon 两条断言改为（只换取值形态，意图不变——图标配色仍被钉住，只是来源从硬编码改为令牌）：

```ts
    expect(iconSrc).toMatch(/tree-icon\.dir \{ fill: var\(--kb-icon-dir\)/);
    expect(iconSrc).toMatch(/tree-icon\.file \{ fill: var\(--kb-icon-file\)/);
```

- [x] **Step 2: ProjectFileTree**——过滤输入框 `style="margin-bottom: 6px"` 迁 scoped `.filter { margin-bottom: var(--kb-space-1); }`；其余模板（el-tree 懒加载、TreeIcon 插槽）与 script 不动。

- [x] **Step 3: BrowseView**——`.head` 换 PageHeader（actions：产品/项目 tag、两个 StatusBadge、工作副本说明 `.loc`、`← 项目首页` 链接）：

```vue
<PageHeader title="代码浏览">
  <template #actions>
    <template v-if="project">
      <el-tag>{{ project.productSlug }} / {{ project.slug }}</el-tag>
      <StatusBadge :status="project.status" />
      <StatusBadge :status="project.indexStatus" />
      <span class="loc">浏览的是工作副本现状（数据随最近一次同步）</span>
      <router-link :to="`/projects/${project.id}`" class="back">← 项目首页</router-link>
    </template>
  </template>
</PageHeader>
```

左树右文 `.layout` 保留，两栏各包 `.kb-card`；scoped 色值：`.loc` 的 `#888`→`var(--kb-text-tertiary)`、`.back` 的 `#0969da`→`var(--kb-link)`、文件头 `var(--el-bg-color, #fff)`→`var(--kb-bg-card)`（去掉 fallback 硬编码）、`.code :deep(pre)` 的 `#fff`/`#eee`→`var(--kb-bg-card)`/`var(--kb-border)`、行号 `#aaa`→`var(--kb-text-tertiary)`、`.line-hl` 的 `#fff8c5`→`var(--kb-hl-bg)`。**`.pane` 与 `.file-head` 两条规则只换色值不改属性与顺序**（断言钉住 `max-height: 70vh; … overflow-y: auto` 与 `position: sticky; top: 0` 的相对顺序）。

- [x] **Step 4: 验证（文件树与浏览页）**

Run: `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts apps/web/src/routes.spec.ts && pnpm --filter @kb/web build`
Expected: 全 PASS（含迁移后的 TreeIcon 断言）；build 成功。

- [x] **Step 5: Commit（文件树与浏览页）**

```bash
git add apps/web/src/components/TreeIcon.vue apps/web/src/components/ProjectFileTree.vue apps/web/src/views/BrowseView.vue apps/web/src/views/project-browse-wiring.spec.ts
git commit -m "style(web): 文件树与代码浏览页视觉统一；TreeIcon 色值令牌化并迁移断言"
```

### Task 12: HistoryView + CommitDiffView + DiffViewer（tasks.md 4.3 后半）

**Files:**
- Modify: `apps/web/src/views/HistoryView.vue`
- Modify: `apps/web/src/views/CommitDiffView.vue`
- Modify: `apps/web/src/components/DiffViewer.vue`

**必保断言（project-browse-wiring）：**
- HistoryView：`route.query.path`、`params.path = filePath.value`、`closable`、`function clearFilePath`、`← 项目首页`、`/diff/${productSlug.value}/${projectSlug.value}`、`function goDiff`、`function goCompare`
- CommitDiffView：`<TreeIcon kind="dir" />`、`<TreeIcon kind="file" />` 逐字保留；文件清单缩进动态 `:style`（`paddingLeft: 8 + row.depth * 14 + 'px'`）保留 + 注释
- DiffViewer CSS 钉死：`.diff` 规则内 `max-height: 70vh; …overflow-y: auto`（顺序不可倒）、`.file-head` 内 `position: sticky; top: 0`、`ref="rootEl"`、`rootEl.value?.scrollTo({ top: 0 })`

- [x] **Step 1: HistoryView**——`.head` 换 PageHeader（actions：产品/项目 tag、StatusBadge、`filePath` 的 closable tag、`← 项目首页` 链接）；`.filters` 换 `.kb-filters`（author `width:140px`、kw `width:220px` 迁 scoped `.f-author`/`.f-kw`；`<span style="flex: 1">` 删除）；表格包 `.kb-card`；asOf/syncing alert 的 `style="margin-top: 6px"` 迁 scoped；scoped 色值：`.loc` 的 `#888`→`var(--kb-text-tertiary)`、`.back` 的 `#0969da`→`var(--kb-link)`、`.review-link` 的 `#1a7f37`→`var(--kb-success-text)`。

- [x] **Step 2: CommitDiffView**——`.head`（← 提交历史 + h2 + tag + StatusBadge）换 PageHeader，返回链接与 tag 进 actions：

```vue
<PageHeader :title="title">
  <template #actions>
    <router-link :to="historyUrl" class="back">← 提交历史</router-link>
    <el-tag v-if="filePath" type="info">文件：{{ filePath }}</el-tag>
    <el-tag v-if="project">{{ project.productSlug }} / {{ project.slug }}</el-tag>
    <StatusBadge v-if="project" :status="project.status" />
  </template>
</PageHeader>
```

统计条与文件清单包 `.kb-card`；scoped 色值按映射表：`.back`/`.browse` 的 `#0969da`→`var(--kb-link)`、`.sum`/`.dirname` 的 `#57606a`→`var(--kb-text-secondary)`、`.add` 的 `#1a7f37`→`var(--kb-success-text)`、`.del` 的 `#cf222e`→`var(--kb-danger-text)`、`.cdv-list` 的 `#eee`→`var(--kb-border)` 与 `border-radius: 4px`→`var(--kb-radius-sm)`、行 border `#f2f3f5`→`var(--kb-border)`、`.cdv-row:hover` 的 `#f7f8fa`→`var(--kb-bg-subtle)`、`.cdv-row.active` 的 `#eaf3ff`→`var(--kb-primary-light-9)`、`.twist` 的 `#6e7781`→`var(--kb-text-secondary)`、`.cdv-none`/`.cdv-more` 的 `#aaa`→`var(--kb-text-tertiary)`；缩进 `:style` 保留 + 注释（同 Task 11 口径）。

- [x] **Step 3: DiffViewer**——scoped 色值：`.diff`/`.file` 的 `#eee`→`var(--kb-border)`、`border-radius: 4px`→`var(--kb-radius-sm)`、`.file-head` 的 `#f7f8fa`→`var(--kb-bg-subtle)`、`.add` 的 `#1a7f37`→`var(--kb-success-text)`、`.del` 的 `#cf222e`→`var(--kb-danger-text)`、`.loc` 的 `#999`→`var(--kb-text-tertiary)`、`.hunk-head` 的 `#f0f6fc`→`var(--kb-primary-light-9)` 与 `#57606a`→`var(--kb-text-secondary)`、`.ln` 的 `#aaa`→`var(--kb-text-tertiary)` 与 `#fafbfc`→`var(--kb-bg-subtle)`、`.cell.del` 的 `#ffebe9`→`var(--kb-del-bg)`、`.cell.add` 的 `#e6ffec`→`var(--kb-add-bg)`。**`.diff` 与 `.file-head` 只换色值，属性与顺序不动**（CSS 断言钉死）。

- [x] **Step 4: 验证（历史与diff页）**

Run: `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts && pnpm --filter @kb/web build`
Expected: PASS；build 成功。

- [x] **Step 5: Commit（历史与diff页）**

```bash
git add apps/web/src/views/HistoryView.vue apps/web/src/views/CommitDiffView.vue apps/web/src/components/DiffViewer.vue
git commit -m "style(web): 历史/diff 页与对比区视觉统一（保留 70vh/sticky 钉死属性）"
```

### Task 13: 通用组件美化（tasks.md 4.4）

**Files:**
- Modify: `apps/web/src/components/StatusBadge.vue`（仅注释级检查，结构不变）
- Modify: `apps/web/src/components/SyncEventTimeline.vue`
- Modify: `apps/web/src/components/ProjectFormDialog.vue`
- Modify: `apps/web/src/components/ProjectNotFound.vue`
- Modify: `apps/web/src/components/ImpactPanel.vue`

**必保断言：**
- ProjectNotFound（project-entry-wiring）：`title="项目不存在"` 逐字保留、不出现「无权访问/没有权限/权限不足」
- SyncEventTimeline（project-browse-wiring 无直接断言；ProjectDetailView 引用 `<SyncEventTimeline` 保留）
- ImpactPanel：`impact-rows.spec.ts` 是纯逻辑测试不受影响

- [x] **Step 1: SyncEventTimeline**——`<pre>` 的 `style="font-size: 12px; background: #f5f7fa; padding: 6px; overflow-x: auto"` 迁 scoped：

```css
.detail-pre {
  font-size: var(--kb-font-size-minor);
  font-family: var(--kb-font-mono);
  background: var(--kb-bg-subtle);
  padding: var(--kb-space-1) var(--kb-space-2);
  overflow-x: auto;
  border-radius: var(--kb-radius-sm);
}
```

模板改 `<pre v-if="e.detail" class="detail-pre">…</pre>`。

- [x] **Step 2: ProjectFormDialog**——scoped 的 `.p12-name` 的 `#999`→`var(--kb-text-tertiary)`；弹窗内若有其它内联定宽迁 scoped；表单结构与校验不动。

- [x] **Step 3: ProjectNotFound**——`el-result` 结构保留（文案断言钉死）；外层包 `.kb-page` 由使用方负责，本组件只确认无需色值改动（el-result 默认观感已被令牌层统一）；如需留白微调只动 scoped padding。

- [x] **Step 4: ImpactPanel**——scoped 色值：`.impact` 的 `#eee`→`var(--kb-border)`、`border-radius: 4px`→`var(--kb-radius-sm)`、`.meta`/`.kind` 的 `#999`→`var(--kb-text-tertiary)`、`.file`/`.anchor-row` 类虚线的 `#eee`→`var(--kb-border)`、`.section-title` 的 `#57606a`→`var(--kb-text-secondary)`、`.none` 的 `#aaa`→`var(--kb-text-tertiary)`。

- [x] **Step 5: StatusBadge**——无样式改动（纯 el-tag，观感由令牌层接管）；打开确认无内联样式与硬编码色值即可，不改不提交（或与本任务其余文件合并提交）。

- [x] **Step 6: 验证**

Run: `pnpm vitest run apps/web/src/views/project-entry-wiring.spec.ts apps/web/src/components/impact-rows.spec.ts && pnpm --filter @kb/web build`
Expected: PASS；build 成功。

- [x] **Step 7: 提交（通用组件令牌化）**

```bash
git add apps/web/src/components/SyncEventTimeline.vue apps/web/src/components/ProjectFormDialog.vue apps/web/src/components/ProjectNotFound.vue apps/web/src/components/ImpactPanel.vue
git commit -m "style(web): 时间线/表单弹窗/空态/影响面板令牌化"
```

### Task 14: LoginView 品牌化独立视觉（tasks.md 4.5）

**Files:**
- Modify: `apps/web/src/views/LoginView.vue`

**必保行为：** script（login 提交、错误提示、跳转 `/`）不动；登录页无侧栏由 `showShell` 保证（Task 3 已做）。

- [x] **Step 1: 重写模板与样式（script 原样）**

```vue
<template>
  <div class="kb-login">
    <el-card class="kb-login__card" shadow="never">
      <div class="kb-login__brand"><span class="kb-login__mark">◆</span>产品代码知识库</div>
      <div class="kb-login__sub">内网代码知识库门户</div>
      <el-form :model="form" @submit.prevent>
        <el-form-item>
          <el-input v-model="form.username" placeholder="用户名" autocomplete="username" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="form.password" type="password" placeholder="密码" show-password
            autocomplete="current-password" @keyup.enter="submit" />
        </el-form-item>
        <el-button class="kb-login__submit" type="primary" :loading="loading" @click="submit">登录</el-button>
      </el-form>
    </el-card>
  </div>
</template>
```

（script 部分逐行保留原文件内容。）`<style scoped>` 新增：

```css
.kb-login {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(180deg, var(--kb-primary-light-9), var(--kb-bg-app));
}
.kb-login__card {
  width: 380px;
  border: 1px solid var(--kb-border);
  border-radius: var(--kb-radius-lg);
  box-shadow: var(--kb-shadow-lg);
}
.kb-login__brand {
  display: flex;
  align-items: center;
  gap: var(--kb-space-2);
  font-size: var(--kb-font-size-section);
  font-weight: var(--kb-font-weight-section);
}
.kb-login__mark { color: var(--kb-primary); }
.kb-login__sub {
  margin-top: var(--kb-space-1);
  margin-bottom: var(--kb-space-4);
  font-size: var(--kb-font-size-assist);
  color: var(--kb-text-tertiary);
}
.kb-login__submit { width: 100%; margin-top: var(--kb-space-1); }
```

原模板 4 处内联 style（外层布局、卡片宽、h2 margin、按钮宽）全部消除。

- [x] **Step 2: 验证**

Run: `pnpm --filter @kb/web build && pnpm test:unit`
Expected: build 成功；全量单测全绿（阶段 4 收口回归）。

- [x] **Step 3: Commit**

```bash
git add apps/web/src/views/LoginView.vue
git commit -m "style(web): 登录页品牌化独立视觉（渐变背景 + 居中大圆角卡片）"
```

---

## 阶段 5：收敛与回归验证（tasks.md 5.1–5.4）

### Task 15: 全站内联样式与色值清扫审计（tasks.md 5.1）

**Files:**
- Modify: 按审计结果清理遗漏文件（预期是 Task 5–14 的查漏补缺，不引入新改动面）

- [x] **Step 1: 色值审计（必须零命中）**

Run: `grep -rEn '#[0-9a-fA-F]{3,8}\b' apps/web/src --include='*.vue' --include='*.css' | grep -v 'styles/tokens.css'`
Expected: **空输出**。若有命中：对照「令牌映射表」补齐语义（映射表没有的色在 tokens.css 新增令牌，取值照抄旧值），然后重跑至零命中。注意：本机 grep 为 ugrep 时零匹配退出码是 1（见记忆），命令返回非 0 不代表写错；输出为空即通过。

- [x] **Step 2: 静态内联样式审计**

Run: `grep -rn 'style="' apps/web/src --include='*.vue'`
Expected: **空输出**（所有静态装饰性内联已迁 scoped/规范类）。

- [x] **Step 3: 动态内联审计（允许清单）**

Run: `grep -rn ':style="' apps/web/src --include='*.vue'`
Expected: 仅 2 处——`views/CommitDiffView.vue` 与 `components/ReviewFilesPanel.vue` 的文件树缩进 `paddingLeft`，且每处上方有「允许的内联豁免」注释。多出的任何一处都要迁 scoped 或补注释说明布局语义。

- [x] **Step 4: 回归**

Run: `pnpm test:unit && pnpm --filter @kb/web build`
Expected: 全绿。

- [x] **Step 5: Commit（如有清理）**

```bash
git add -A apps/web/src
git commit -m "style(web): 内联样式与硬编码色值清扫收口（零命中）"
```

### Task 16: 装配测试兼容与全量回归（tasks.md 5.2 + 5.3）

- [x] **Step 1: 全量单测**

Run: `pnpm test:unit`
Expected: 全绿。若有红：先判断是不是「断言绑定了本轮已迁移/重构的模板形态」——是则按「只换选择器形态、不改意图、不减条数」迁移该断言（本计划 Task 3/11 已迁移 3 处：`to=`→`index=` ×3、TreeIcon fill ×2）；不是则是真回归，修复实现。

- [x] **Step 2: 构建（vue-tsc + vite build）**

Run: `pnpm --filter @kb/web build`
Expected: 成功（web 是本 change 唯一改动面；如需全仓证据可加跑根 `pnpm build`）。

- [x] **Step 3: Commit（如有断言迁移遗漏补迁）**

```bash
git add -A apps/web/src
git commit -m "test(web): 装配测试断言与新结构对齐收口"
```

### Task 17: 17 个验收场景手动走查（tasks.md 5.4）

**Files:** 无代码改动（发现问题回上游任务修复后重跑）

- [x] **Step 1: 起本地环境**

```bash
pnpm dev:pg && pnpm migrate
pnpm dev:api   # 终端 1
pnpm dev:worker  # 如需项目列表有数据（可选）
pnpm dev:web   # 终端 2 → http://localhost:5173
```

- [x] **Step 2: web-nav-shell 9 场景逐条走查**

| # | 场景 | 操作与预期 |
|---|---|---|
| 1 | 登录后进入全站任意页面 | 登录后任一页：左侧树形菜单 + 右侧内容区，无顶部导航条 |
| 2 | 登录页无导航 | 退出后访问 `/login`：无侧栏，全屏居中登录卡 |
| 3 | 有专属菜单项页面高亮 | 进 `/reviews`：「评审」菜单项高亮 |
| 4 | 动态路由归一高亮 | 进任一 `/projects/123` → 「项目」高亮；`/reviews/45` → 「评审」高亮 |
| 5 | 普通用户无管理分组 | user 角色登录：无「管理」分组 |
| 6 | 管理员有管理分组 | admin 登录：「管理」分组含产品/用户管理 |
| 7 | 未读角标显示 | 有未读（可在通知中心制造）→ 通知项角标数字，>99 显 99+ |
| 8 | 未读为 0 或取数失败隐藏角标 | 全部已读后回到有侧栏页 → 无角标 |
| 9 | 退出 | 点退出 → 调 `/auth/logout` 并跳 `/login` |

- [x] **Step 3: web-visual-system 8 场景逐条走查**

| # | 场景 | 操作与预期 |
|---|---|---|
| 1 | 令牌统一生效 | 任一页 EP 按钮/表格/表单：主色为靛蓝 #4F46E5、圆角/阴影全站一致 |
| 2 | 统一页头 | 项目/检索/问答/评审/订阅/设置/通知/管理页：同一套页头排版 |
| 3 | 列表卡片容器 | 项目列表/评审列表：表格在统一卡片内，表头弱底 600 字重 |
| 4 | 空数据状态 | 任一空列表（如无通知）：统一 el-empty 居中卡片内 |
| 5 | 登录页独立美化 | `/login`：品牌标识 + 居中大圆角卡片 + 渐变背景 |
| 6 | 内联样式收敛 | 已由 Task 15 的 grep 门禁保证（可复查一次） |
| 7 | 1280px 无横滚 | 浏览器视口 1280×800 走一遍主要页（项目/详情/浏览/历史/diff/评审/问答）：主体无横向滚动条 |
| 8 | 回归验证 | `pnpm test:unit` 全绿 + `pnpm --filter @kb/web build` 成功（Task 16 已做，此处确认即可） |

- [x] **Step 4: 行为零回归专项**——评审列表翻页/筛选 → 进详情 → 浏览器返回：页码与筛选保留、滚动位置还原（keep-alive + scrollBehavior）；通知角标在路由切换时刷新；`data-test` 钩子已在 Task 16 的测试全绿中保真。

- [x] **Step 5: 走查结论记录**

在 tasks.md 勾选 5.4 并（如走查发现问题）回对应任务修复后重走该场景；全部通过即本 change 实施完成，进入 Comet Verify 流程。

---

## 任务 ↔ tasks.md 对照表（18 项全覆盖）

| tasks.md | 计划任务 |
|---|---|
| 1.1 / 1.2 | Task 1 |
| 2.1 / 2.2 / 2.3 | Task 2（nav.ts 前置）+ Task 3 |
| 3.1 | Task 5 |
| 3.2 | Task 6 |
| 3.3 | Task 7 |
| 3.4 | Task 8 |
| 4.1 | Task 9 |
| 4.2 | Task 10 |
| 4.3 | Task 11 + Task 12 |
| 4.4 | Task 13 |
| 4.5 | Task 14 |
| 5.1 | Task 15 |
| 5.2 / 5.3 | Task 16 |
| 5.4 | Task 17 |
