## 1. 数据层（迁移与实体）

- [x] 1.1 新增迁移 `1760000000013-ProjectDisable`（`ALTER TABLE projects ADD COLUMN disabled_at TIMESTAMPTZ`，down 为 `DROP COLUMN IF EXISTS disabled_at`），类名 `ProjectDisable1760000000013`，并在 `packages/db/src/data-source.ts` 的 import 与 `migrations` 数组两处注册
- [x] 1.2 `packages/db/src/entities/project.entity.ts` 补 `disabled_at` 列映射（可空 timestamptz）
- [x] 1.3 `packages/shared/src/dto.ts` 的 `ProjectViewDto` 加 `disabledAt: string | null`；`apps/api/src/projects/projects.view.ts` 白名单逐字段补该字段（凭据不出 API 的收口纪律）
- [x] 1.4 kb-core：`packages/kb-core/src/audit.ts` 的 `AuditKind` 加成员 `'project-admin'`（≤16 字符）；`packages/kb-core/src/project.ts` 的 `ProjectRow` 补 `disabled_at`；`packages/kb-core/src/projects-meta.ts` 的 `ProjectMeta` 加 `disabledAt` 并同步 `listProjectMetas` 的两个 SQL 投影分支

## 2. api（PATCH 停用/恢复与触发闸门）

- [x] 2.1 `apps/api/src/projects/dto.ts`：`UpdateProjectDto` 加停用/恢复字段与停用原因字段，沿用 `present` 约定（避免 `@IsOptional()` 吞 null 打到 NOT NULL 列）
- [x] 2.2 `apps/api/src/projects/projects.service.ts`：`INFRA_FIELDS` 追加该字段（非 admin 整体 403、零部分落库）；SET 分支置 `now()` / 清 NULL；写审计 kind `project-admin`（detail `{action, actor:{id,username,role}, reason?}`，不落凭据材料）；`toViewRow` 补 `disabledAt`
- [x] 2.3 `apps/api/src/sync/sync.controller.ts`：`import`/`sync`/`reindex` 对停用项目返回 409（与既有冲突族同文案），`GET :id/events` 保持可读
- [x] 2.4 api 测试：扩展 `apps/api/test/projects-config.int.spec.ts`（admin 停用/恢复落库与回显、项目管理员停用 403 整体拒绝、停用与恢复幂等、原因出现在同步事件时间线）与 `apps/api/test/sync-trigger.int.spec.ts`（停用项目三触发 409、恢复后 202 受理）

## 3. worker（真正停轮询）

- [x] 3.1 `apps/worker/src/watch/watch-scheduler.service.ts`：`reconcileAll` 的 select 加 `disabledAt` 并跳过停用行（对账据此撤销其既有重复调度）
- [x] 3.2 `apps/worker/src/watch/watch.processor.ts`：`runProjectWatch` 入口读回 `disabledAt` 并早退（写 `watch` 审计 skip），使定时轮询与 hook 唤醒同受闸门约束
- [x] 3.3 `apps/worker/src/review/timeout.processor.ts`：`review()` 投影加 `p.disabled_at`，在 `!row` 与终态两个早退之后加停用静默早退（不提醒、不升级、不写 escalated 去重行、不改评审状态）
- [x] 3.4 worker 测试：`watch-scheduler.spec.ts`（对账跳过并撤销停用项目调度）、`watch.processor.spec.ts`（闸门空轮、唤醒路径不产生同步轮次）、`review/timeout.processor.spec.ts`（静默且评审状态不变）

## 4. web 管理端

- [x] 4.1 `apps/web/src/views/ProjectListView.vue`：已停用项目标注（新增独立「维护状态」列（`<el-tag type="info">已停用</el-tag>`），不动 `StatusBadge`）+ 默认折叠 + 「显示已停用（N）」切换
- [x] 4.2 `apps/web/src/views/ProjectDetailView.vue`：管理卡加「停用/恢复」按钮（admin-only，含停用原因输入）+ 已停用横幅；`apps/web/src/api.ts` 补 PATCH helper
- [x] 4.3 web wiring spec：pin 列表折叠/标注与详情页停用按钮接线（沿用 `project-entry-wiring.spec.ts` 的源码文本断言风格）

## 5. 文档与端到端验证

- [x] 5.1 `docs/kb-platform/architecture.md`（§4 数据模型 `projects` 行补列说明、迁移数 12→13）与 `docs/kb-platform/user-guide.md` §3.7（管理面停用/恢复操作）
- [x] 5.2 `docs/kb-platform/software-manual.md` §6.1（产品管理与项目接入补停用）、`docs/kb-platform/deploy.md` 与 `server-deploy-runbook.md`（本轮带 1 个迁移、升级须重跑 migrate）、CLAUDE.md 与 AGENTS.md 速览段
- [x] 5.3 全量验证：`pnpm test:unit`、`KB_IT=1 pnpm test:int`、`pnpm --filter @kb/web build` 全绿
- [x] 5.4 端到端走查：admin 停用项目 4/6 → 一个 tick 后不再产生 watch job、hook 唤醒不产生同步、列表标注与折叠正确；三个手动触发端点 409；检索/浏览/问答/MCP 仍可用且 QA `notice` 有停用提示；恢复后一个 tick 内恢复轮询
