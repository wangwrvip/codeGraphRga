# 项目访问白名单使用说明

本手册面向**管理员与普通用户**，讲清平台的「项目访问白名单」机制：哪些项目默认可见、
怎么把用户加进/移出一个项目的可访问名单、名单变更何时生效，以及**升级上线时必须知道的
「存量收紧」效应**（务必先读第五节）。

对应能力：`kb-project-access`（change `group-project-access`）与 `kb-admin-management`
（change `project-admin-delegation`，管理面按项目委托）。对应实现：
`packages/kb-core/src/project-access.ts`（可见性判定核心）+ `apps/api/src/projects/access.*`（REST 与守卫）
+ `apps/api/src/sync/sync.controller.ts`（sync/reindex/events 管理面委托挂载）
+ `apps/api/src/users/users.service.ts`（受限选人）
+ `apps/mcp/src/tools/`（MCP 三工具同源过滤）+ `apps/web/src/views/ProjectDetailView.vue`（管理界面）。
入口：项目详情页右侧「项目资料」→「可访问用户」（admin 与项目管理员可见可操作）。

---

## 一、语义

平台对项目采用**白名单制、默认封闭**的可见性模型，五条基本规则：

1. **默认仅管理员可见**：一个项目在未被配置任何名单时，只有 admin 角色能看到它；
   普通用户（user）必须在项目的「可访问用户」名单里，才可见、可进入。
2. **名单变更即时生效**：判定每次请求都直查数据库、不设缓存——添加后该用户**立即可见可进入**；
   移除后**立即失去**可见性与访问，并且其对该项目的既有订阅会在同一事务内**一并清除**
   （不再收到该项目的任何动态推送，不会出现「列表里看不见却还在收通知」的缝隙）。
3. **未授权 ≠ 403，而是与「项目不存在」完全相同的 404**：普通用户访问未授权项目的任何
   项目级接口，得到的就是查无此项目时同一个响应体（`404 {"message":"项目不存在"}`）——
   防枚举，不泄露「项目其实存在」这一事实。
4. **管理员恒可见全部项目；管理面按项目委托**：admin 行为不变；此外**项目名单内的普通用户
   即该项目的项目管理员**——可触发同步/重建索引、查看同步历史、修改 9 个项目级配置字段、
   维护该项目名单与选人。基础设施字段（名称/SVN 地址/凭据/hook token）、项目创建/删除/导入
   仍仅 admin；名单外用户对这些管理动作得到与「项目不存在」一致的 404（防枚举纪律延伸到管理面）。
5. **停用用户保留名单**：账号被停用再重新启用后，无需管理员重新添加即自动恢复访问
   （停用者本就无法登录，名单不必联动清理）。

## 二、操作路径

项目详情页右侧「项目资料」→「可访问用户」段（admin 与项目管理员可见可操作）：

- 当前名单以**用户名标签**展示；未配置时显示「未配置（仅管理员可见）」。
- **添加**：在搜索框按用户名远程检索（搜索走字段收敛的受限选人，只回 id/用户名）→ 选中 → 点「添加」→ 点「保存」。
- **移除**：点用户名标签上的 **×** → 点「保存」。
- **保存即整体替换生效**：提交的名单就是该项目全部可访问用户（不是增量）；
  移除某用户时，服务端会同时清除他对该项目的订阅（界面上也有同样提示）。

## 三、API

名单管理 GET/PUT 挂方法级 `@Roles('admin','user')` + `ProjectAccessGuard`（名单外 404 同形；
未登录 401 由会话守卫兜），错误全中文：

```bash
# 读当前名单（项目不存在 → 404 项目不存在）
GET /admin/projects/:id/access
# → 200 {"users":[{"userId":7,"username":"wushichuan","addedAt":"…"}]}

# 写名单：整体替换。body.userIds 即替换后的完整名单（正整数、不含重复）
PUT /admin/projects/:id/access   {"userIds":[7,8]}
# → 200 {"users":[…替换后的名单…]}
# 空数组 [] = 清空名单（收紧为仅 admin 可见）
# 校验失败 → 400（userIds 必须是数组/正整数数组/含重复 id）；用户 id 不存在 → 404 用户不存在：7
```

```bash
# 受限选人（admin 与项目管理员）：只回 {id, username}，LIMIT 50，q 模糊匹配用户名
GET /admin/projects/:id/access/users?q=<关键词>

# 同步/重建/历史（admin 与项目管理员；名单外 404「项目不存在」同形）
POST /admin/projects/:id/sync | /reindex   → 202 {jobId}
GET  /admin/projects/:id/events            → 200 [SyncEvent…]
POST /admin/projects/:id/import            → 仅 admin（user 一律 403「需要管理员权限」）

# PATCH 字段分级：9 个配置字段对项目管理员开放（钳位/合并语义与 admin 一致）；
# name/svnUrl/credentials/hookToken 仅 admin——项目管理员提交含任一基础设施字段的
# 请求被整体拒绝（403，零部分落库）。新增管理字段默认按基础设施字段处理。
```

入参校验三面（非数组/非正整数/含重复）与用户存在性都在写入前收口；变更在一个事务里
完成「精确增删 + 级联删订阅 + 审计」，未变成员的 `addedAt` 保持不变。

**审计**：每次保存写一条 `sync_events`，`kind='project-access'`，detail 白名单
`{action:'set', actor:{id,username,role}, added:[{id,username}], removed:[{id,username}]}`——
只有操作者标识与用户 id/用户名，不含任何敏感值。

## 四、覆盖面

白名单在 **API 层一处强制**（统一项目访问守卫 + 列表过滤 + MCP 同源判定），覆盖：

- **REST**：项目列表/详情、提交历史、diff/对比、检索（符号/全文/调用链）、文件浏览、
  影响面、QA（问答与会话）、订阅、评审。普通用户对未授权项目的直连一律得到与
  「项目不存在」相同的 404；admin 全量不受限。
- **MCP**：`kb_projects` 列表按请求者过滤（只列其可访问项目）；
  `kb_explore` / `kb_svn_history` 对未授权项目返回与「项目不存在」**同一模板**的中文错误文本
  （仅回显的引用本身不同），且「可用项目」提示清单也只含该用户可访问的项目——
  拒绝信息本身不泄露全量项目清单。

## 五、升级须知（D5，务必先读）

1. **部署顺序：migration → api → web**。compose 全栈部署用
   `docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`
   一次性完成（mcp 镜像随 `--build` 一并更新）；注意 **mcp 是独立进程/镜像，必须真正重建重启
   才会获得名单过滤能力**——旧进程继续跑旧代码时不会过滤。
2. **上线瞬间全部存量项目对所有普通用户不可见——这是预期行为（存量收紧），不是故障**。
   默认封闭语义对新项目是基线、对存量项目是收紧，无需任何数据回填；恢复访问的唯一途径是
   **逐项目由管理员添加可访问用户**（操作路径见第二节）。请提前把「给谁开哪个项目」的清单
   准备好，上线后按清单逐项目配置。
3. 无新增环境变量；无数据回填；migration 只建 `project_user_access` 表，不改任何既有数据。
4. **回滚**：代码回滚即恢复全量可见（`project_user_access` 表留在库里无害，旧代码不读它）；
   若需连表一起回滚，单独执行 `pnpm --filter @kb/db migration:revert`。
5. **已知边界**：被移除用户的历史站内信与已指派给他的评审**不自动清理**——他打开这些
   评审会得到 404、无法流转；滞留评审由既有的评审超时提醒/升级机制兜底处理，无需人工干预。

## 六、项目管理员开放面速查

**项目管理员** = 该项目「可访问用户」名单内的普通用户（语义见第一节规则 4）。
管理动作的开放/封闭边界一张表：

| 开放（admin 与项目管理员） | 仅 admin |
| --- | --- |
| 触发同步 `POST …/sync`、重建索引 `POST …/reindex`、查看同步历史 `GET …/events` | 导入 `POST …/import`、项目创建/删除 |
| `PATCH /admin/projects/:id` 的 9 个配置字段：watchIntervalSec / quietHours / autoReview / defaultReviewerIds / reviewTimeoutHours / reviewEscalateHours / aiReviewEnabled / aiEngine / llmSummaryEnabled | 同一 PATCH 上的基础设施字段 name / svnUrl / credentials / hookToken（项目管理员提交含任一字段的请求被整体拒绝，403 零部分落库） |
| 名单读写 `GET/PUT /admin/projects/:id/access`、受限选人 `GET /admin/projects/:id/access/users`（只回 id/用户名）、review-routes 管理（`GET/PUT /admin/projects/:id/review-routes`，整体替换 + PUT 审计） | 全局用户管理（`/admin/users`） |

名单外用户调用开放面得到与「项目不存在」一致的 404（防枚举）；基础设施字段属 admin 专属面，
与第一节规则 4 的边界口径一致。

注：review-routes 已随 multi-reviewer-consensus 对项目管理员开放并有管理端入口（项目详情『评审人设置』）；多数决（2/3 等）、表态撤回、评审重开属后续独立 change。
