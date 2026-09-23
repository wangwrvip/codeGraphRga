# Tasks: group-project-access

> 前置依赖：`admin-user-management` 已交付（选人复用 `GET /admin/users?q=`；角色两级 user/admin 即「分组」）。
> 需求修订（2026-09-23）：组别实体砍掉，本清单为修订后范围。

## 1. 数据模型

- [ ] 1.1 migration：`project_user_access`（project_id/user_id 外键 + 唯一约束 + 时间戳），含回滚脚本，`pnpm migrate` 通过
- [ ] 1.2 可见性判定查询/纯函数：项目对请求者可见 ⇔ admin 或名单命中；单测覆盖命中/未命中/admin 短路

## 2. API：名单管理

- [ ] 2.1 项目访问名单读写端点（仅 admin；形状按 Design Doc：整体替换 vs 增量）；输入校验（项目/用户存在；非法 400/404）
- [ ] 2.2 名单变更审计记档（kind 与 detail 白名单按 Design Doc，不含敏感值）
- [ ] 2.3 API 集成测试：名单读写 + 非管理员 403 错误面 + 添加/移除的可见性即时变化

## 3. 访问控制强制

- [ ] 3.1 `GET /projects` 按请求者过滤（admin 全量；user 仅名单命中项目，无名单命中则空列表）
- [ ] 3.2 统一项目访问守卫：挂到全部项目级用户侧控制器（历史/浏览/检索/订阅/评审/QA），未授权与不存在同形 404
- [ ] 3.3 MCP 面拦截：`kb_projects` 列表过滤与 `kb_explore`/`kb_svn_history` 项目访问同样受限
- [ ] 3.4 拦截矩阵集测：逐端点族枚举验证（user 未授权 404 / 名单成员放行 / admin 全量）

## 4. Web：项目详情白名单段

- [ ] 4.1 `api.ts` 增加名单读写调用
- [ ] 4.2 `ProjectDetailView` 右侧「项目资料」aside 新增白名单管理段（仅 admin 可操作；展示当前名单 + 添加/移除；选人复用用户搜索；范式同 AI 初审设置段）

## 5. 验证与收尾

- [ ] 5.1 验收走查：未配置名单仅 admin 可见；添加用户立即可见可进入；移除立即失去；user 直连未授权 id 404；admin 恒全量；MCP 受限
- [ ] 5.2 `pnpm test:unit` 与相关集成测试全绿；`pnpm smoke` 通过
- [ ] 5.3 文档：`docs/kb-platform/` 项目访问白名单说明（含「升级须知：上线即收紧，逐项目添加用户」）
