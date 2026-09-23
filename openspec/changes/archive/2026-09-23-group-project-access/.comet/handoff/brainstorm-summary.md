# Brainstorm Summary

- Change: group-project-access
- Date: 2026-09-23
- 状态: **用户已确认**（2026-09-23 1c 确认闸通过，含重写后 4 件 openspec 产物的确认）

## 确认的技术方案

- **产品维度（用户裁定）**：仅项目级白名单；产品只是展示分组维度，不做产品级名单。
- **强制架构（用户裁定方案 A：守卫集中制）**：
  - `ProjectAccessGuard`（Nest 守卫）挂 6 个 `@Controller('projects')` 用户侧控制器，覆盖 11 条路径路由；读 `req.user`（SessionsGuard 已挂）+ `req.params.id`；守卫先于管道运行，id 非整数直接 404。
  - projectId 非路径参数的面显式断言：`GET /reviews`（service 过滤）、`GET /reviews/:id` 全族（载入后断言）、`/qa/sessions` 列表过滤 + 详情断言、`POST /subscriptions`（body.projectId 断言）、`GET /subscriptions`（过滤）。
  - 判定核心在 kb-core：`canAccess` / `visibleProjectIds`（admin 返回 null 哨兵=全量）/ `listProjectMetas(ds, viewer?)` 过滤扩展——api↔mcp 共用（verifyPat 同款分工）。
  - MCP：kb_explore/kb_svn_history 解析 projectId 后断言（未授权与不存在同文案）；kb_projects 走过滤版 listProjectMetas。
  - 拒绝形状：`404 {message:'项目不存在'}` 与 `ProjectsService.get`（projects.service.ts:149）逐字同形。
  - `GET /notifications` 不动（历史收件箱是用户自己的历史数据）。
- **名单管理 API**：`GET/PUT /admin/projects/:id/access`，PUT 全量替换 `{userIds:number[]}`（review-routes 先例、幂等、与 delta spec「添加并保存」吻合）。校验：项目 404、数组含非整数/重复 400、用户不存在 404、停用用户允许（启用即恢复）、admin 可入名单（冗余无害）。
- **级联**：PUT 事务内 diff 出 removed 用户 → 删其对本项目的 subscriptions（关闭渠道推送泄露，worker 不可改下的 API 侧最小闭合）。
- **审计**：`writeAudit(mgr, projectId, 'project-access', 'ok', {action:'set', added:[{id,username}], removed:[{id,username}]})`，kind 联合扩展，detail 白名单无敏感值。
- **UI**：ProjectDetailView 右栏「可访问用户」卡片（v-if admin，.ai-settings 同款范式）：tag 名单 + 远程搜索 `GET /admin/users?q=` + 保存触发 PUT；编辑副本独立拉取防 5s 轮询覆盖。api.ts 增 getProjectAccess/putProjectAccess。顺手修复：ProjectListView user 分组改由 projects 行 productSlug 自分组（现状 user 侧恒空分组缺陷）。
- **数据模型**：`project_user_access(project_id, user_id, UNIQUE, created_at, user_id 索引)`，外键 ON DELETE CASCADE，回滚 DROP TABLE；存量收紧天然成立零回填。

## 关键取舍与风险

- 守卫集中制固有权衡：新增用户侧路由默认无防线 → 拦截矩阵集测（tasks 3.4）+ 评审清单兜底（用户已知悉并选定）。
- 守卫依赖「路径参数名恒为 `id`」的仓库既有约定（6 控制器已实证一致）。
- 被移除用户的评审指派残留：无法打开/流转（404），滞留至超时升级——已知边界记档，后续 change 可做清理。
- 上线瞬间全部存量项目对 user 不可见（用户已裁定的预期收紧）；回滚 = 代码回滚。

## 测试策略

- 单测：判定核心（admin 短路/命中/未命中/null 哨兵）、守卫（无 id 直通/非整数 404/同形文案/放行）、PUT 校验形状。
- 集测：拦截矩阵逐端点族 × {user 未授权 404 同形 / 名单成员放行 / admin 全量}（REST+MCP）、三处列表过滤、access 读写与 403/404/400 面、级联删订阅、qa 会话 404。
- E2E：浏览器 3 账号走查（wushichuan 加/移除闭环、wangzhiqiang 恒不见、admin 恒全量）。
- 回归：`pnpm test:unit` 全绿 + `pnpm smoke`。

## Spec Patch

已确认回写 delta spec（kb-project-access）：
1. 名单管理需求补整体替换语义句 + 新增「整体替换」场景；
2. 「移除用户即时失效」THEN 补订阅级联清除；
3. 新增「停用用户保留名单，启用即恢复」场景。
