# project-admin-delegation Tasks

## 1. api 守卫与判定核心

- [x] 1.1 守卫判定落地（按 Design Doc §2 复用 ProjectAccessGuard，方法级挂载：开放路由 `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`，零新守卫、仅更新守卫文件头注释）及单测（名单内/名单外/admin/未登录 × 404 同形断言）
- [x] 1.2 挂载组合验证：类级 @Roles('admin') 兜底面不受影响——import 路由回归断言（user 一律 403，名单内外同码）

## 2. api 端点开放

- [x] 2.1 sync.controller：sync / reindex / events 三路由挂新守卫（import 保持 admin-only）+ 单测（项目管理员触发 202、名单外 404 同形、项目管理员 import 403）
- [x] 2.2 projects.controller PATCH 字段分级：基础设施字段常量清单（name/svnUrl/credentials/hookToken），非 admin 操作者提交即整体拒绝（403、零部分落库），9 个配置字段对项目管理员开放且钳位/合并语义不变 + 单测
- [x] 2.3 access.controller：GET/PUT 挂新守卫；审计 detail 补操作者标识（白名单字段，不含敏感材料）+ 单测（项目管理员整体替换、移除级联删订阅、自移出、名单外 404 同形）
- [x] 2.4 受限选人端点 GET /projects/:id/access/users?q=（守卫同名单面，返回收敛字段）+ 单测（项目管理员可用、字段收敛断言、名单外 404 同形）

## 3. web 管理面放开

- [x] 3.1 ProjectDetailView：门控从 isAdmin 改为 isProjectAdmin 判定（role==='admin' || 项目可加载）——同步/重建按钮、AI 初审设置卡、可访问用户名单卡、events 拉取四处一致
- [x] 3.2 ProjectListView 行内「同步」按钮门控同判定（导入保持 admin-only）；api.ts 增受限选人 helper，名单卡选人调用切换

## 4. 测试与文档

- [x] 4.1 web wiring spec 扩展：pin 五处接线点（详情四点 + 列表同步按钮）与新判定，沿用 source-text spec 先例
- [x] 4.2 验证：全量 `pnpm test:unit` + `pnpm --filter @kb/web build` + HTTP 级三账号走查矩阵（admin/名单内/名单外 × sync/PATCH/access/选人/404 同形）
- [ ] 4.3 docs/kb-platform/project-access-guide.md 权限口径更新（项目管理员语义、开放面清单、基础设施字段边界）
