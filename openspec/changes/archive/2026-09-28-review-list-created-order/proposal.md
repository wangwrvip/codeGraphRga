# proposal: review-list-created-order

## Why

评审列表（`GET /reviews`，评审页数据源）当前按 `r.revision DESC` 排序——revision 是**项目内** SVN 修订号，只在单项目视图内可比。默认评审页不带项目过滤时跨项目混排，两个项目的修订号互不可比，列表顺序相对创建时间是乱的（后创建的评审可能排在前面），用户无法按时间线找到最新评审。

## What Changes

- 评审列表查询排序口径改为**按创建时间倒序**（`created_at DESC`，最新在前），`id DESC` 作稳定 tiebreaker（同刻并列时分页稳定）。
- 过滤（projectId/status/mine/可见性）与分页语义不变；`total` 计数不受排序影响。
- web 侧零改动（列表直接消费 API `items` 顺序，无本地排序）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `code-review-workflow`: 新增「评审列表排序」requirement——列表页排序口径从「项目内修订号倒序」改为「创建时间倒序 + id 稳定并列序」。

## Impact

- `apps/api/src/reviews/reviews.service.ts`：`list()` 明细查询的 `ORDER BY` 一处（现状 `r.revision DESC, r.id DESC` → `r.created_at DESC, r.id DESC`）。
- `apps/api/src/reviews/reviews.service.spec.ts`：新增 `list()` 排序用例（TDD 先红后绿）。
- 不涉及 schema/迁移/新 API/跨模块；MCP 面 `kb_svn_history` 的 revision DESC 属 history 查询，不在本次范围。
