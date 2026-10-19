---
comet_change: project-disable
role: technical-design
canonical_spec: openspec
archived-with: 2026-10-19-project-disable
status: final
---

# project-disable 技术设计

> 高层方案框架见 `openspec/changes/project-disable/design.md`（决策 D1–D8）；本文是**逐文件**的深度技术设计：实现落点、边界条件、测试策略、风险与迁移。canonical spec 仍是 OpenSpec 的 3 个 delta spec。

## 1. 目标与语义边界

「停用」= 不再维护的项目的一等状态：**停止轮询与同步、拒绝手动触发、静默评审超时**，但**数据仍可读**（标注而非拦截）。

- 停用**不动** `PROJECT_STATUS` 语义：`projects.status` 由同步管道独占写（`SvnSyncProcessor` 第一行置 `syncing`、终态回写 `ready/error`），停用与它是正交维度。
- 停用**不做**硬删除、不删索引、不动 `last_synced_rev`。
- 恢复是纯逆操作，一个对账周期（默认 10s）内自动恢复轮询。

## 2. 现状锚点（全部经源码核对）

| 关注点 | 位置 | 事实 |
| --- | --- | --- |
| 唯一汇合点 | `apps/worker/src/watch/watch.processor.ts:153` `runProjectWatch` | 定时轮询（调度器 `project-watch`）与 hook 唤醒（`wake-scan` → 入队 `project-watch`）都经 `dispatchWatchJob`（`:380`）落到它 |
| 调度对账 | `apps/worker/src/watch/watch-scheduler.service.ts:145` `reconcileAll` | 按 DB 算期望集合 `desired`；第 1 步差集删除 `removeJobScheduler(exist.key)`（`:179-183`）⇒ 过滤掉即**真正撤销**重复调度 |
| 对账时机 | `watch.processor.ts:273` `await this.scheduler?.syncSchedules()` | 挂在每轮 wake-scan tick 末尾，默认 10s（`KB_WATCH_WAKE_TICK_SEC`）⇒ 无需重启 worker、无需 api→worker 通道 |
| 入队路径 ① | 调度器 `project-watch` → `runProjectWatch` | 定期轮询 |
| 入队路径 ② | `runWakeScan`（`:221`）→ `watchQueue.add('project-watch')` | hook 唤醒；项目 id 来自 Redis 键 `kb:hook:wake:<id>`，**不经 DB 过滤** |
| 入队路径 ③ | `apps/api/src/sync/sync.controller.ts:20/28/36` | `POST /admin/projects/:id/{import,sync,reindex}` → `enqueueSync` |
| 入队路径 ④ | `apps/api/src/history/history.service.ts:71` | `GET /projects/:id/commits` 的**滞后回源**也调 `enqueueSync`（读路径！） |
| 单飞行 | `apps/api/src/queue/sync-queue.service.ts:24` | 进行中（active/waiting/delayed）返回同一 `jobId`，否则移除残留后重投 |
| 评审超时 | `apps/worker/src/review/timeout.processor.ts:56` `run` | 两个早退：`!row`（`:58`）、`TERMINAL`（`:63`）；升级去重键=审计行 `review/info{reason:'timeout-escalated'}`（`:116`） |
| 超时排定 | `apps/worker/src/review/review.processor.ts:209` `scheduleTimeouts` | 新建评审时排 `remind`/`escalate` 两个 delayed job |
| 读侧标注面 | `packages/shared/src/dto.ts:5` + `apps/api/src/projects/projects.view.ts:5` + `packages/kb-core/src/projects-meta.ts:11/26` | `toProjectView` 是「凭据不出 API」的收口（新字段必须显式挑选）；`listProjectMetas` 两个 SQL 分支 |
| QA 通道 | `packages/shared/src/qa-events.ts:16`；发射 `apps/api/src/qa/qa.service.ts:221/243`；消费 `apps/web/src/views/qa-view-model.ts:92` | `notice{kind, symbol?}`，`applyNotice` 是 if/else 文案映射 |
| 审计 | `packages/kb-core/src/audit.ts:7-26` | `AuditKind` 联合；`sync_events.kind VARCHAR(16) NOT NULL` **无 CHECK** ⇒ 新成员免迁移，但**必须 ≤16 字符** |
| 迁移注册 | `packages/db/src/data-source.ts:17` | 数组字面量，顺序即执行顺序；现存 `1760000000000`–`1760000000010` + `…012`（无 `…011`） |
| 停用先例 | `apps/api/src/users/users.service.ts`（`users.disabled` + audit `{action:'disable'\|'enable'}`）；PAT `revoked_at` | 存储取 `revoked_at` 的**可空时间戳**形态，传输取 `users` 的**布尔开关**形态 |
| 反面教材 | `products.status ∈ {active,disabled}` | REST/UI/徽标齐备但**无任何执行点**——本 change 不复刻：每处状态都对应一个可断言的行为 |

## 3. 逐文件设计

### 3.1 数据层

- 新增 `packages/db/src/migrations/1760000000013-ProjectDisable.ts`，类名 `ProjectDisable1760000000013`：

```
up:   ALTER TABLE projects ADD COLUMN disabled_at TIMESTAMPTZ
down: ALTER TABLE projects DROP COLUMN IF EXISTS disabled_at
```

  additive nullable ⇒ 存量行全 NULL、无需回填、无索引（`disabled_at` 只做非空判定，`projects` 行数小）。注释照 `1760000000012-AiReviewBatch.ts` 的体例写明「部署侧 load 新镜像后必须重跑 migrate」。
- 注册进 `packages/db/src/data-source.ts:17` 的数组**末尾**。
- `packages/db/src/entities/project.entity.ts` 在项目级配置段（`watch_interval_sec` 附近）追加：

```ts
@Column({ name: 'disabled_at', type: 'timestamptz', nullable: true }) disabledAt!: Date | null;
```

- 为什么不是布尔列：`disabled_at` 记录「何时停用」，是运维事后唯一可查的事实；「是否停用」= 非空判定，零额外列。
- **不加 reason 列**（收窄说明见 §9）。

### 3.2 api：DTO 与字段分级

`apps/api/src/projects/dto.ts` 的 `UpdateProjectDto` 追加（沿用既有 `present` 口径：`null` 对布尔无意义）：

```ts
/** 停用（true）/ 恢复（false）。停用记服务端时刻且幂等（重复停用不刷新），恢复置 NULL。仅 admin（见 INFRA_FIELDS）。 */
@ValidateIf(present) @IsBoolean() disabled?: boolean;

/** 停用原因，可选，≤200 字符；**只写审计 detail，不落列**。仅在 disabled=true 时有意义，恢复时忽略。 */
@IsOptional() @IsString() @MaxLength(DISABLED_REASON_MAX) disabledReason?: string;
```

`apps/api/src/projects/projects.service.ts`：

- `INFRA_FIELDS`（`:44`）追加 `'disabled', 'disabledReason'`。既有前置闸（`:228`）会给非 admin 提交任一者 → `403 需要管理员权限`，**先于任何 SET 构造与查库**，零部分落库。
- `update()` 的 SET 段：

```ts
if (dto.disabled !== undefined) {
  // 停用用裸表达式（幂等的来源）：重复停用不刷新时刻；恢复直接置 NULL
  if (dto.disabled) sets.push('disabled_at = COALESCE(disabled_at, now())');
  else push(null, 'disabled_at');
}
```

- 审计（业务写成功之后、非事务；与既有 `cred/p12-convert` 同位）：

```ts
if (dto.disabled !== undefined) {
  await writeAudit(this.ds, id, 'project-admin', 'ok', {
    action: dto.disabled ? 'disable' : 'restore',
    actor: { id: actor.id, username: actor.username, role: actor.role },
    ...(dto.disabled && dto.disabledReason ? { reason: dto.disabledReason } : {}),
  });
}
```

- **注记（最终审查修复轮）**：上面片段的 `if (dto.disabled !== undefined)` 只表达「写入时机 + detail 白名单」；
  **门控已改为「状态真变才写」**（预读 `oldDisabledAt` + `disabledChanged`）——幂等与审计口径以 §5
  「重复停用 / 重复恢复」两行为准，此处不再重复。
- `toViewRow`（`:314`）追加 `disabledAt: r.disabled_at ?? null`。`list()`/`get()` 走 `SELECT p.*` ⇒ 新列自动在行里，无需改 SQL。
- `projects.view.ts` 的 `toProjectView` 追加：

```ts
disabledAt: p.disabledAt ? new Date(p.disabledAt).toISOString() : null,
```

### 3.3 api：三个手动触发 409

`apps/api/src/sync/sync.controller.ts` 新增私有方法并在三处入口**先于** `enqueueSync` 调用：

```ts
private async assertEnabled(id: number): Promise<void> {
  const row = (await this.ds.query('SELECT disabled_at FROM projects WHERE id=$1', [id]))[0];
  if (row?.disabled_at) {
    throw new HttpException('项目已停用，无法触发同步；请先恢复', HttpStatus.CONFLICT);
  }
}
```

- **为什么在 controller 而不是 `enqueueSync`**：`history.service.ts:71` 的滞后回源同样调用 `enqueueSync`，那是**读**接口；闸门放进去会让 `GET /projects/:id/commits` 在停用时炸成 409。闸门必须落在「人主动触发同步」的写接口上。
- **为什么 409 而不是 403**：既有冲突族先例（`apps/api/src/search/search.service.ts` 的 `'项目索引未就绪'` / `'项目索引不存在'` 皆 `CONFLICT`）；403 在本仓语义是「权限不足」，而 admin 自己触发也会被拒。
- 项目不存在时**保持既有行为**（不额外加 404 分支），不在本 change 引入行为漂移。

### 3.4 api：读时回源收口（D9，设计阶段新发现）

`apps/api/src/history/history.service.ts:64-72` 的滞后分支追加停用判定：

```ts
if (!row.disabled_at && head !== null && (maxRev === null || maxRev < head)) {
  syncing = true;
  void this.queue.enqueueSync(projectId, 'auto').catch(() => undefined);
}
```

`row` 已是 `getProjectRow` 的产物（`SELECT p.*` ⇒ 含 `disabled_at`），因此只需给 `packages/kb-core/src/project.ts` 的 `ProjectRow` 加一个**可选**字段：

```ts
/** 停用时刻（可空）；SELECT p.* 已含该列，读侧据此停掉滞后回源 */
disabled_at?: Date | null;
```

零额外查询。停用项目的历史页只回缓存 + `asOf`，`syncing` 恒 `false`。

### 3.5 worker：调度侧过滤

`watch-scheduler.service.ts`：

```ts
// reconcileAll（:146）
const rows = await this.ds.getRepository(ProjectEntity).find({
  where: { disabledAt: IsNull() },
  select: { id: true, watchIntervalSec: true },
  order: { id: 'ASC' },
});
```

```ts
// reconcileProject（:163）——与「项目已删」同一分支：未命中即无需调度，reconcile 会清残留
const row = await this.ds.getRepository(ProjectEntity).findOne({
  where: { id: projectId, disabledAt: IsNull() },
  select: { id: true, watchIntervalSec: true },
});
```

`IsNull` 从 `typeorm` 导入（此处是 `find()` 而非 `query()`，不用裸 SQL）。效果：停用项目不进 `desired` ⇒ `reconcile` 第 1 步按 key `removeJobScheduler('watch:<id>')` 撤掉重复调度。**这是「真的停轮询」，不是「跑了再跳过」**。`wake-scan` 自身调度无项目维度，不受影响。

### 3.6 worker：入口闸门

`watch.processor.ts` 的 `runProjectWatch`：

```ts
const project = await repo.findOne({
  where: { id: projectId },
  select: { id: true, status: true, lastSyncedRev: true, updatedAt: true, disabledAt: true },
});
if (!project) throw new Error(`项目 ${projectId} 不存在，无法执行提交监听`);

// ⓪ 停用闸门：在 syncing 守卫**之前**、咨询锁**之前**。返回空轮而非抛错 ——
//    抛错会走 on('failed') 的终态化（置 status=error + 给 admin 告警），把「正常停用」误报成故障。
if (project.disabledAt) {
  await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'skip', skip: 'disabled' });
  return emptyRound();
}
```

- 位置理由：先于 syncing 守卫 ⇒ 停用项目不再刷 `already-syncing`/`takeover` 噪声；先于咨询锁 ⇒ 不占连接、不留锁；返回 `emptyRound()` ⇒ 不触发失败终态化。
- **为什么入口闸不可省**（调度移除只省成本，正确性靠这里）：① 撤调度与在途 job 之间存在窗口，已入队的 `project-watch`/`watch-now` 仍会跑；② hook 唤醒的项目 id 从 Redis 键来（`:229`），永不经 DB 过滤；③ 运维手改 DB 或局部回滚调度时。三条都退化为「一次空轮 + 一条 skip 审计」。
- 审计复用 `phase:'skip'` + `skip:'disabled'`：与既有 `already-syncing`/`lock-busy` 同族，时间线按 phase 聚合不必新增分支。

### 3.7 worker：评审超时静默

`timeout.processor.ts`：

```ts
// TimeoutRow（:13）追加
disabled_at: Date | null;

// review()（:107）的 SQL 追加 p.disabled_at

// run()：紧接 TERMINAL 早退（:63）之后
if (row.disabled_at) {
  logInfo('review-timeout', `项目 ${row.project_id} 已停用，跳过${escalate ? '升级' : ''}提醒（评审 ${reviewId}）`);
  return;
}
```

- 放在 `!row` 与 `TERMINAL` 两个早退之后：那两条是更强的理由，顺序不影响结果；放在任何 notify/audit 之前，保证零副作用。
- **绝不改评审状态**：只 `return`，不写 `reviews`、不写 `decided_at/decided_by`。
- **不写审计**（与「静默」一致：否则每次超时都往时间线丢一条噪声）。副作用：升级去重键依赖的 `review/info{reason:'timeout-escalated'}` 不会写入 ⇒ 若此后恢复，升级会重新触发一次完整提醒——这正是期望行为（恢复后重新计时提醒是对的），写入 §5。
- `scheduleTimeouts`（`review.processor.ts:209`）**不做**停用判定：排定发生在新建评审时，而停用项目不会再产生新评审（同步已被闸门拦住）；既有 delayed job 到期时由上面的静默接住。这样「恢复后新排定的超时提醒正常」天然成立。

### 3.8 读侧标注

- `packages/shared/src/dto.ts` 的 `ProjectViewDto` 追加 `disabledAt: string | null;`（线上 JSON 形态，与 `toProjectView` 的 ISO 化一致）。
- `apps/web/src/api.ts:18` 的 `ProjectView` 接口同步加 `disabledAt: string | null`。
- `packages/kb-core/src/projects-meta.ts`：`ProjectMeta` 加 `disabledAt: string | null`；`listProjectMetas` 的**两个** SQL 分支都补 `p.disabled_at`（`:29-40`），map 里 `disabledAt: r.disabled_at === null ? null : new Date(r.disabled_at as string).toISOString()`。
- **不改**：search / browse / history / diff / compare 的响应内容逐字不变（QA 只多发一个 notice 事件，见下）。

### 3.9 QA 标注

- `packages/shared/src/qa-events.ts:16`：

```ts
export type QaNoticeKind = 'stripped-sentence' | 'truncated-context' | 'project-disabled';
| { event: 'notice'; data: { kind: QaNoticeKind; symbol?: string; disabledAt?: string } }
```

  向后兼容：既有两个 kind 不带 `disabledAt`。
- `apps/api/src/qa/qa.service.ts`：在 `const row = await getProjectRowCore(ds, projectId)`（`:134`）之后、`assertIndexReady` 之后、**任何 return 分支之前**发 notice：

```ts
if (row.disabled_at) write({ event: 'notice', data: { kind: 'project-disabled', disabledAt: new Date(row.disabled_at).toISOString() } });
```

  位置覆盖全部五条出口（重复短路回放 / 缓存回放 / 检索零命中「未找到」/ 降级 / 正常）。**事件顺序**：`notice` 允许先于 `meta` 到达——消费端 `applyNotice`（`qa-view-model.ts:92`）只 append 到 notices 列表，与 meta 无依赖；接线测试要钉住这一点。
- `qa-view-model.ts:92` 的 if/else 改映射：`'project-disabled'` → 「该项目已停用（不再维护），知识库内容可能滞后，回答仅供参考」。**文案不带日期**（避免时区歧义；`disabledAt` 留给未来更精确的展示）。
- **不改答案口径**：不往 prompt 追加停用声明——prompt 承载的是「不臆测」语义，加停用声明会诱导模型自我设限；标注归 UI 层（与 D5「标注不拦截」一致）。

### 3.10 审计 kind

`packages/kb-core/src/audit.ts:7-26` 追加成员，并写清 detail 白名单：

```ts
// 'project-admin'：项目生命周期写操作（disable/restore）。detail 白名单
// {action:'disable'|'restore', actor:{id,username,role}[, reason]}——绝不含凭据材料。
| 'project-admin';
```

- 长度：`sync_events.kind` 是 `VARCHAR(16) NOT NULL`、**无 CHECK** ⇒ 新成员免迁移；`'project-admin'` = 13 字符 ✓。`'project-lifecycle'`（17）会溢出，**不取**。
- 与平台级的 `'user-admin'`（`projectId=null`）对称：本 kind **带项目归属**（`projectId=id`），故时间线能按项目聚合。

### 3.11 web

`apps/web/src/api.ts` 与既有 `updateProjectAiConfig`（`:181`）并列新增：

```ts
export function setProjectDisabled(projectId: number, disabled: boolean, reason?: string): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, {
    disabled, ...(disabled && reason ? { disabledReason: reason } : {}),
  }).then((r) => r.data);
}
```

`apps/web/src/views/ProjectDetailView.vue`：

- 页面主区顶部：`p.disabledAt` 存在时渲染 `el-alert type="warning"`「该项目已停用（<本地日期>），已停止轮询与同步；历史、检索与问答仍可读」。**不依赖 `canManage`**——所有可读者都该看到。
- 管理卡（`:44` `v-if="canManage"`）内新增「维护状态」段，门控 `isAdmin`（**不是** `canManage`：项目管理员不得停用，后端 `INFRA_FIELDS` 会给 403，UI 提前隐藏避免「看着能点却必失败」）：
  - 未停用：「停用」按钮 → `ElMessageBox.prompt({ inputPlaceholder: '停用原因（可选，仅记录进审计）', inputValidator: v => !v || v.length <= 200 })`；确认且非空则带 reason，取消即放弃。
  - 已停用：「恢复」按钮 → `ElMessageBox.confirm`（说明「恢复后一个对账周期内自动恢复轮询；停用期间积累的提交会作为一批处理」）。
- 停用时把同卡的「同步 / 重建索引」按钮置 `disabled`（后端已 409 兜底，UI 层避免无谓失败）+ 顶部 alert 已解释原因。

`apps/web/src/views/ProjectListView.vue`：

- 新增「维护状态」列（`width="110"`）：`row.disabledAt ? <el-tag type="info" size="small">已停用</el-tag> : '—'`。
- **不碰** `StatusBadge :status="row.status"`（`:14`）——那列是同步状态；停用是正交维度，塞进去会覆盖真实状态。
- 分组折叠：`groups` computed（`:53`）改为按产品返回 `{ product, active, disabled }`；行集 = `active` ∪（展开时 `disabled`），配一个 `<el-button text>` 切换，按钮文案 `已停用（N）`（**必须带数字**，否则折叠会被读成「项目被删」）。admin 与 user 两条分支都要处理。
- 停用行的「同步」按钮 `v-if="!row.disabledAt"`（后端 409 兜底）。
- 新增接线测试 `apps/web/src/views/project-list-wiring.spec.ts`（源码断言，与既有 wiring spec 同族）：列表页存在「维护状态」列与「已停用（N）」切换按钮；详情页停用按钮所在段受 `isAdmin` 门控。

### 3.12 文档落点（Build 阶段执行，此处登记）

`docs/kb-platform/architecture.md` §4 行 + 迁移计数 12→13；`user-guide.md` §3.7；`software-manual.md` §6.1；`deploy.md`（迁移清单/计数）；`server-deploy-runbook.md`（迁移计数两处）；`CLAUDE.md` 与 `AGENTS.md` 各追加一节速览。

## 4. Build 阶段需同步更新的测试夹具

新增必填字段会打断既有夹具，属预期工作量：

- `ProjectViewDto.disabledAt`（api 集成/单测里构造视图对象的用例）。
- `ProjectMeta.disabledAt`（MCP 相关用例）。
- `TimeoutRow.disabled_at`（`timeout.processor.spec.ts` 的伪行）。
- web `ProjectView`（列表/详情视图用例）。`ProjectRow.disabled_at` 声明为**可选**，故 kb-core 既有夹具零改动。

## 5. 边界条件与已知边界

| 情形 | 行为 | 说明 |
| --- | --- | --- |
| 停用瞬间正有一轮在途 | 该轮跑完，自行回写终态与下游（影响面/通知/评审） | 闸门在轮次入口；不打断在途轮是刻意选择（半途中断会留下不一致的中间态） |
| 停用后进程恰好死在在途一轮中途 | `status` 停在 `syncing`，**直到下次 worker 重启**由 `reconcileStaleSyncing`（`watch-worker.service.ts:113`）回收 | 调度已被撤 ⇒ 没有后续轮次触发 `runProjectWatch` 的租约接管（`:166`）。可达但窄：恢复项目后轮次回来，租约接管立即生效 |
| 停用期间仓库有新提交 | 不处理、不跳过：恢复后首轮把 `(last_synced_rev, HEAD]` 当**一个批次** | 语义正确（这些提交确实发生了）；通知/评审会一次性涌出，用户手册须写明 |
| 停用项目被手动「加入评审」 | **允许**（不闸） | `POST /projects/:id/commits/:rev/review` 只建评审行、不跑同步管道、不触碰工作副本（`history.service.ts:115`） |
| 停用项目被 QA 提问 | 允许，附 `project-disabled` notice 标注 | 与 D5「标注不拦截」一致 |
| 重复停用 | `disabled_at` 不变（`COALESCE`） | 幂等由 SQL 给出，不依赖应用层判断；**审计只在状态真变时写入（应用层变更检测），时刻由 SQL 的 `COALESCE` 保证不刷新** |
| 重复恢复 | `disabled_at` 保持 NULL | **审计只在状态真变时写入（应用层变更检测）；重复恢复即重新置 NULL，SQL 层天然幂等** |
| 项目管理员提交 `disabled`/`disabledReason` | 403 整体拒绝，零部分落库 | `INFRA_FIELDS` 前置闸 |
| 恢复后升级提醒 | 会重新完整触发一次 | 静默期不写 `timeout-escalated` 审计 ⇒ 去重闸无既有行 |
| 审计 kind 长度 | `'project-admin'` 13 ≤ 16 | 无 CHECK 的隐式约束；注释里写明「勿加长」 |

## 6. 测试策略

| 层级 | 文件 | 断言要点 |
| --- | --- | --- |
| api 集成 | `apps/api/test/projects-config.int.spec.ts` | 停用/恢复落库与 `disabledAt` 回显；重复停用**不刷新时刻**（记 t1 → 再停用 → t1 不变）；恢复置 NULL；项目管理员 403 且 `disabled_at` 不变；审计行 `kind='project-admin'`、`action`、`actor`、有无 `reason` 两种形态；**状态未变 ⇒ 零新增审计行**（重复停用、对启用中项目恢复各一条） |
| api 集成 | `apps/api/test/sync-trigger.int.spec.ts` | 停用后 import/sync/reindex 皆 409，且队列**无** `project:<id>:sync` job；恢复后 202；`events` 仍 200 |
| api 集成 | 同上（新增用例） | `GET /projects/:id/commits` 对停用项目 `syncing === false` 且零入队（D9 守卫） |
| worker 单测 | `apps/worker/src/watch/watch-scheduler.spec.ts` | `reconcileAll` 对停用行不建 `watch:<id>`；既有该 key 被 `removeJobScheduler` |
| worker 单测 | `apps/worker/src/watch/watch.processor.spec.ts` | 停用项目 `runProjectWatch` 返回空轮、**零次** `sync.process`、写 `watch/info{phase:'skip',skip:'disabled'}`；且**停用优先于 syncing**（`status='syncing'` + 停用 ⇒ 走 disabled，不写 `already-syncing`） |
| worker 单测 | `apps/worker/src/review/timeout.processor.spec.ts` | 停用项目 remind/escalate 皆不调 notify、不写审计、`reviews.status` 不变；未停用路径回归不变 |
| web | `apps/web/src/views/qa-view-model.spec.ts` | `'project-disabled'` 文案；notice 先于 meta 到达仍能渲染 |
| web | `apps/web/src/views/project-list-wiring.spec.ts`（新） | 维护状态列、「已停用（N）」折叠切换、详情页停用段 `isAdmin` 门控 |
| 端到端（Verify 阶段人工走查） | — | 真停项目 4/6 → 一个 tick 内 watch 时间线停滞 → 触发同步得 409 → 恢复 → 一个 tick 内恢复轮询 |

## 7. 风险与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 闸门在轮次入口 ⇒ 在途一轮跑完 | 停用后仍可能收到一批通知/评审 | 刻意选择（不产生半途中间态）；用户手册写明；停用期间无可避免的历史批次已在 §5 记录 |
| 停用后进程死亡留下的 `syncing` 残留 | 需等下次 worker 重启回收 | 已知边界，不新增机制（恢复轮次后会立刻租约接管） |
| 409 闸门只在 controller 三处 | 将来新增「人主动触发同步」的写接口会漏闸 | 在 `sync.controller` 与 `INFRA_FIELDS` 两处注释里写明「新增触发入口必须同样加闸」；测试钉住三处 |
| 第四条入队路径（读时回源）此前未在范围表述中 | 「停用即不再同步」在 D9 之前不闭合 | D9 收口；若团队认为「打开历史页即补数据」应保留，撤掉这一行条件即可（代价：停用项目仍可被一次 GET 触发真实同步） |
| 列表默认折叠被误读为「项目被删」 | 用户困惑 | 「已停用（N）」数字标注 + 详情页横幅 + 用户手册 |
| `QaNoticeKind` 加值是两端契约 | 只改一端 → 前端显示原始 kind | spec 与 Design Doc 双处记录；`qa-view-model.spec.ts` 钉住文案；notice 允许先于 meta 由接线测试钉住 |
| `sync_events.kind` 无 CHECK 但限 16 字符 | 溢出会 500 | 取 13 字符的 `'project-admin'`；`AuditKind` 注释写明上限 |

## 8. 迁移与部署

- 单条 additive DDL（`1760000000013`）：无回填、无索引、可随时 `down`。
- 部署顺序沿用既有：`load 新镜像 → migrate → up`。旧 api 与旧 worker 在新列存在后仍可正常工作（不读 `disabled_at` 即无影响）。
- **不新增 `KB_*` 环境变量** ⇒ `ops/docker-compose.yml` 的显式白名单无需改动。

## 9. 与 OpenSpec 产物的对应

- 3 个 delta spec（`kb-admin-management` ×2 requirement、`commit-watch-notify` ×1、`code-review-workflow` ×1；共 5 requirement / 30 scenario）已覆盖全部新增系统行为。**本轮无 Spec Patch**，故不重生成 handoff（`handoff_hash` 不变）。
- D9 与「手动加入评审不闸」属**实现收口**与**显式不处理边界**，不新增或改写需求文本。
- 对高层 `design.md` 的精确化（不改其决策）：D2 的「闸门两处」在实现层实为「调度侧过滤 + 轮次入口闸」，另加 D9 对第四条入队路径的收口；D8「停用原因不占列」在本设计里落实为 `disabledReason` 只进审计 detail。
