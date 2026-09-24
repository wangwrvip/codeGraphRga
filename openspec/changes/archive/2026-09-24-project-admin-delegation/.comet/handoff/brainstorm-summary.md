# Brainstorm Summary

- Change: project-admin-delegation
- Date: 2026-09-24

## 确认的技术方案（用户已确认，2026-09-24 设计确认闸通过）

**守卫挂载 = 方案 A：复用 ProjectAccessGuard + 方法级 @Roles 覆盖（零新守卫）**
- 机制依据（仓内事实）：`RolesGuard` 用 `getAllAndOverride([handler, class])` → 方法级 `@Roles('admin','user')` 覆盖类级 `@Roles('admin')`；全局守卫（Sessions→Roles）先于路由守卫运行。
- 开放路由（sync/reindex/events、PATCH :id、GET/PUT access、新 GET :id/access/users）：`@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`（方法级）。404 同形由同一守卫代码构造性保证。
- 不动路由：import（user 一律 403）、列表/创建/GET :id（类级 admin 兜底）。

**PATCH 字段分级**：`ProjectsService.update(id, dto, actor)`；非 admin 提交 `INFRA_FIELDS=['name','svnUrl','credentials','hookToken']` 任一 → 403「需要管理员权限」原子拒绝（零部分落库）；9 配置字段钳位/合并语义不变；向前兼容规则=新管理字段默认进 INFRA_FIELDS。

**受限选人**：AccessController 新 `GET :id/access/users?q=`（同款两装饰器）；`UsersService.listForPicker(q)` 显式列 `SELECT u.id, u.username`（不含 email/role/disabled），ILIKE+LIMIT 50；停用用户照常返回（名单停用可逆语义）；UsersModule 导出、ProjectsModule 注入。

**审计 actor**：project-access 审计 detail 白名单扩展 `{action, actor:{id,username,role}, added, removed}`。

**web**：`canManage = isAdmin || 项目已加载`（p 非 undefined ⇔ 过守卫 ⇔ 名单内）；详情页四处（同步/重建按钮、AI 设置卡、名单卡、events 拉取）统一换判定；列表页同步按钮全员渲染、导入保持 isAdmin；名单卡选人全员切受限端点，api.ts 增 `searchAccessUsers`。

## 关键取舍与风险

- 名单自管扩散 = 用户明示语义（「名单内=项目管理员」），审计 actor 可追责。
- 守卫每请求一次 EXISTS 查询（无缓存）——名单即时生效的既有取舍，与用户侧同账。
- 基础设施字段清单向前兼容靠集中常量 + 「新增默认禁改」规则。
- 五处门控漏改风险 → wiring spec pin。

## 测试策略

api 单测（update 字段矩阵/listForPicker 收敛/审计 actor）+ auth-matrix int spec 增 delegation 矩阵（404 逐字同形）+ web wiring spec 扩展 + verify 阶段 HTTP 三账号走查。

## Spec Patch

无（delta spec 已覆盖：选人未钉路径、审计只要求记操作者、PATCH 拒绝只要求整体拒绝）。

## 边界（用户明确）

多人评审全票通过、review-routes UI 不在本 change（记入后续评审 change）。
