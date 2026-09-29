# web-ui-refresh 任务清单

> 令牌取值与菜单分组结构以 Design 阶段（brainstorming + Design Doc）确认为准后再实施。

## 1. 设计令牌层与全局样式基座

- [x] 1.1 新建 `apps/web/src/styles/` 样式层（令牌定义、Element Plus 变量映射、基础重置、页头/卡片/表格/空状态规范类），并在 `main.ts` 中于 EP 样式之后引入
- [x] 1.2 按 Design Doc 落地令牌取值（主色与功能色、圆角、间距、阴影梯度、字体层级、背景层次）

## 2. 布局壳重构（web-nav-shell）

- [x] 2.1 重写 `App.vue` 布局壳：`el-aside` 固定侧栏 + 右侧内容区，`el-menu` 竖向树形导航（分组子菜单、router 模式、`default-active` 含动态路由归一映射），移除顶部导航条
- [x] 2.2 侧栏信息区：品牌标题区、admin 管理分组条件渲染、通知未读角标（保留 `data-test="nav-unread"` 与取数逻辑）、退出入口
- [x] 2.3 登录页脱离壳层渲染（`/login` 无侧栏，保持 `showNav` 语义）

## 3. 功能页美化（列表/管理/交互页）

- [x] 3.1 `ProjectListView`：产品分组卡片化 + 统一页头 + 表格观感
- [x] 3.2 `ReviewListView`、`NotificationsView`、`SubscriptionsView`：统一页头/卡片/筛选区规范
- [x] 3.3 `ProductManageView`、`UserManageView`、`SettingsView`：统一页头/卡片/表单规范
- [x] 3.4 `SearchView`、`QaView`：检索/对话界面按新规范美化（结果区、会话列表、气泡样式）

## 4. 详情与复杂页美化

- [x] 4.1 `ProjectDetailView`：项目信息头部 + 分区卡片
- [x] 4.2 `ReviewDetailView` 及其子面板（`ReviewFilesPanel`、`ReviewCommentList`）：左右分栏视觉统一
- [ ] 4.3 `BrowseView`（含 `ProjectFileTree`、`TreeIcon`）、`HistoryView`、`CommitDiffView`（`DiffViewer`）：文件树/时间线/代码对比区视觉统一
- [ ] 4.4 通用组件美化：`StatusBadge`、`SyncEventTimeline`、`ProjectFormDialog`、`ProjectNotFound`、`ImpactPanel`
- [ ] 4.5 `LoginView` 品牌化独立视觉

## 5. 收敛与回归验证

- [ ] 5.1 全站内联样式清扫：审计视图/组件模板，装饰性 `style="..."` 与硬编码色值清零（布局性最小内联允许保留并注释）
- [ ] 5.2 装配测试兼容：如断言绑定旧顶栏 DOM 则迁移到新结构等价钩子（只换选择器不改意图），`pnpm test:unit` 全绿
- [ ] 5.3 `pnpm build`（vue-tsc + vite build）通过
- [ ] 5.4 按 spec 验收场景走查：1280px+ 无横向滚动、菜单高亮/角标/admin 可见性/退出、keep-alive 与滚动还原不回归
