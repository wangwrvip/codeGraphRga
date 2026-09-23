# Design: group-project-access

> 需求修订记录：2026-09-23 用户修订砍掉组别实体（原方案 groups 表 / users.group_id / 产品-项目两级授权 / 组管理页），改为「角色即分组 + 项目级用户白名单」。修订原文：`.comet/requirement-revision-2026-09-23.md`。本文件为修订后的高层框架；技术深化在 Design Doc 阶段完成。

## Context

项目挂在产品下（`projects.product_id → products`）；`GET /projects`（登录即可）与 `/admin/projects` 共用 `ProjectsService.list()`，全量返回、零过滤。用户侧项目级接口散布多个控制器（历史、浏览、检索、订阅、评审、QA），MCP 面经 PAT 鉴权后同样按 projectId 直查。无任何授权表。前序 change `admin-user-management` 已交付用户管理页与 `GET /admin/users?q=` 搜索（本 change 选人控件复用）；角色两级 user/admin 不变。

「分组」语义按修订直接复用 `users.role`：admin = 不受限的管理组，user = 需逐项目授权的普通组——不建组实体、不加列。

## Goals / Non-Goals

**Goals:**
- 白名单制访问模型在 **API 层一处强制**：项目默认仅 admin 可见，user 被列入名单才可见/可访问。
- 名单管理落在项目详情（owner 语境），admin 操作，复用既有选人搜索。
- 覆盖全部用户侧项目访问面（REST + MCP），未授权访问不泄露项目存在性。
- 存量项目上线即收紧（默认封闭语义天然成立）。

**Non-Goals:**
- 组别实体、多名单并集、项目内操作级权限（读写不区分，可见即可访问）。
- 产品级名单（用户指令只提项目；产品维度是否需要留 Open Questions）。
- 用户管理页改动、角色体系扩展。
- worker/同步/通知编排的任何改动。

## Decisions

### D1 「分组」= 复用 users.role，无组实体
- 2026-09-23 用户修订裁定：分组就是用户管理的两类（用户/管理员）。admin 恒全量、user 逐项目授权，无需任何新实体或 users 表改动。
- 备选「保留组实体仅简化授权」被否：用户明确砍掉组别；当前规模单项目白名单足够。

### D2 授权存储：一张 `project_user_access` 白名单表
- 行形状：`(project_id, user_id)`，唯一约束防重复；一行 = 该用户可访问该项目。
- 默认封闭：**无行即仅 admin 可见**——存量收紧、新项目基线、移除即失效，全部由同一语义覆盖，无需数据回填或状态列。
- 备选「users 加可见项目数组/黑名单制」被否：白名单制是用户裁定（默认最小可见面）；黑名单默认开放与收紧目标相反。

### D3 强制点：统一项目访问守卫 + 列表过滤
- 列表：`GET /projects` 按请求者计算可见集合过滤（user = 名单命中的项目）；`/admin/projects` 不变（admin 全量）。
- 项目级端点：一个守卫（按 projectId 参数解析 + 校验请求者可见性）统一挂到全部用户侧项目控制器与 MCP 工具的项目访问路径；**未授权与不存在同形返回 404**，不泄露存在性。
- admin 短路：守卫内 role=admin 直接放行。
- 名单变更即时生效：判定走查库，不引入缓存（记档：规模变大再加）。

### D4 既有 capability 规格不改写
- 访问控制是平台级闸门，各功能规格（历史/检索/QA/MCP）描述功能行为，未承诺全员可见；闸门语义集中在 `kb-project-access` 一处。

### D5 上线收紧（默认封闭）迁移须知
- migration 只建表，不改既有数据；代码上线瞬间全部存量项目对 user 不可见——**这是用户裁定的预期行为**（「存量也收紧」），部署顺序：migration → api/web → 各项目 admin 逐项目添加可访问用户。
- 文档写「升级须知」一节；回滚 = 代码回滚即恢复全量可见（表保留无害）。

## Risks / Trade-offs

- [端点覆盖遗漏] → 统一守卫 + 集测拦截矩阵（逐端点族枚举：历史/浏览/检索/订阅/评审/QA/MCP）。
- [上线瞬间「突然看不见」] → 用户已裁定预期行为；升级须知 + 逐项目加人的操作顺序。
- [逐项目配人 vs 组批量的效率] → 当前规模项目/用户数小，可接受；若后续项目多且团队稳定，再评估恢复组维度（记档，不在本 change）。
- [性能：每请求算可见集] → SQL JOIN 直算；当前规模不引入缓存。

## Migration Plan

1. migration：`project_user_access`（project_id/user_id 外键 + 唯一约束 + 时间戳），可回滚（DROP TABLE）。
2. 部署顺序：migration → api → web；上线后逐项目添加用户再开放使用。
3. 回滚策略：代码回滚即恢复全量可见（表保留无害）。

## Open Questions

（转交 Design Doc / 实现阶段）
- **过滤落点全集**：GET /projects、项目详情、浏览/检索、QA、MCP（`kb_projects`/`kb_explore`/`kb_svn_history`）、订阅、评审路由各自如何拦截——逐面枚举与实现挂载点。
- **名单管理 API 形态**：`PUT /admin/projects/:id/access` 整体替换（同 review-routes 先例）vs 增量 POST/DELETE。
- **响应语义**：未授权统一 404（与不存在同形，防枚举）已定方向；各面的错误形状细节 Design Doc 定。
- **产品维度**：产品本身是否也需要名单（当前仅项目级；用户指令只提项目）。
- **停用用户与名单**：停用账号能否留在名单中（倾向允许——停用者本就无法登录，启用即恢复访问，名单不必联动清理）。
- **名单变更审计**：记档 kind 与 detail 白名单（对齐 user-admin 先例）。
- **守卫对路径中 projectId 的解析方式**（Param 装饰器统一 vs 每控制器显式调用）。
