import type { RouteRecordRaw } from 'vue-router';

/** 路由表独立成文件：不 import 创建 router 的副作用（createWebHistory 需要 DOM），
 *  便于在 node 环境下用 createMemoryHistory 直接断言匹配结果（routes.spec.ts）。 */
export const routes: RouteRecordRaw[] = [
  { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
  { path: '/', component: () => import('./views/ProjectListView.vue') },
  { path: '/products', component: () => import('./views/ProductManageView.vue'), meta: { admin: true } },
  { path: '/users', component: () => import('./views/UserManageView.vue'), meta: { admin: true } },
  { path: '/projects/:id', component: () => import('./views/ProjectDetailView.vue') },
  // 定制台账（平台侧可写）：静态段 customizations 使其不受 /browse 通配影响（scorer 静态段优先，
  // 与 /diff 同理）；菜单归一由 nav.ts 的 ['/projects','/'] 前缀天然覆盖「项目」项，零额外登记。
  { path: '/projects/:id/customizations', component: () => import('./views/CustomizationLedgerView.vue') },
  { path: '/search', component: () => import('./views/SearchView.vue') },
  // 评审页（T15）。放在这里是为了与其它具名页聚在一起——**不是**因为「必须排在 /browse 之前」：
  // 实测（vue-router 4.6.4）把这两条挪到 `/browse/:productSlug/:projectSlug/:path(.*)?` **之后**，
  // `resolve('/reviews/12')` 仍匹配 `/reviews/:id`（`:path(.*)*` 与 `/:a/:b/:path(.*)?` 等更宽的
  // **参数式**通配结论同样不变；注：裸 `*` 在本版本**构造时即抛错**——vue-router 4 要求通配写成
  // 带自定义正则的参数——所以它不在此列）——该版本 scorer 让静态段优先于参数段，故顺序不构成正确性前提。
  // 保留一条顺序断言的**实际价值**只是「防止后来人误以为顺序有约束而做出错误改动」，不是正确性守卫。
  { path: '/reviews', component: () => import('./views/ReviewListView.vue') },
  { path: '/reviews/:id', component: () => import('./views/ReviewDetailView.vue') },
  // 订阅设置与通知中心（T16）。两条都是**静态段**路径（不含参数），与下面的 `/browse/...` 通配形状不同，
  // 故不存在「被通配解释成产品/项目」的风险，顺序同样不是正确性前提（机制见上一条注释与 routes.spec.ts）。
  { path: '/settings/subscriptions', component: () => import('./views/SubscriptionsView.vue') },
  // 个人设置（T6）：PAT 自服务。同为静态段，无通配歧义（机制见上一条注释）
  { path: '/settings', component: () => import('./views/SettingsView.vue') },
  { path: '/notifications', component: () => import('./views/NotificationsView.vue') },
  // 问答（T10）：SSE 流式对话。同为静态段，无通配歧义（机制见上一条注释）
  { path: '/qa', component: () => import('./views/QaView.vue') },
  // 定制录入（customization-entry）：协作组菜单；准入 admin/customizer（router.beforeEach 的 meta.roles 闸）
  { path: '/customization-entry', component: () => import('./views/CustomizationEntryView.vue'), meta: { roles: ['admin', 'customizer'] } },
  // 型号配置（customization-entry）：管理组菜单；admin-only（复用既有 meta.admin 闸）
  { path: '/customization-models', component: () => import('./views/ModelConfigView.vue'), meta: { admin: true } },
  // 必须是具名 + 可选的 `:path(.*)?`：vue-router 4 里裸 `*` 编译出的模式不匹配任何路径
  // （matched 为空 → 整页空白），而 `:path(.*)*` 会得到数组参数、BrowseView 的 routePath() 会渲染出空路径。
  { path: '/browse/:productSlug/:projectSlug/:path(.*)?', component: () => import('./views/BrowseView.vue') },
  { path: '/history/:productSlug/:projectSlug', component: () => import('./views/HistoryView.vue') },
  // 历史 diff 详情页（评审页同款「左文件树 + 右对比」）：静态段 diff 打头，与 /history 一样
  // 不受 /browse 通配影响（vue-router 4 scorer 静态段优先）。query 两种形态：?rev=N（单修订）
  // 或 ?from=A&to=B（区间对比），由 CommitDiffView 自行校验。
  { path: '/diff/:productSlug/:projectSlug', component: () => import('./views/CommitDiffView.vue') },
];
