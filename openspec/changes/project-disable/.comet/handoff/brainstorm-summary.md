# Brainstorm Summary

- Change: project-disable
- Date: 2026-10-16

## 确认的技术方案

（用户已于 2026-10-16 在 comet-design Step 1c 逐条明确确认，本轮无任何未确认项。）

1. **存储**：迁移 `1760000000013` 给 `projects` 加 `disabled_at TIMESTAMPTZ NULL`（additive、存量全 NULL、无回填、无新环境变量），注册进 `packages/db/src/data-source.ts` 的迁移数组末尾。取「可空生命周期时间戳」（PAT `revoked_at` 同族），不重载 `PROJECT_STATUS`、不加布尔列。
2. **PATCH 形态**：DTO 收布尔 `disabled`，列存时间戳——停用 `disabled_at = COALESCE(disabled_at, now())`（重复停用不刷新时刻，幂等由 SQL 给出），恢复 `disabled_at = NULL`。可选 `disabledReason`（≤200）只进审计 detail，**不占列**。两者一并进 `INFRA_FIELDS`：非 admin 提交任一即 403 整体拒绝、零部分落库。
3. **闸门两处 + 一条设计发现收口**：调度侧 `reconcileAll` 过滤停用行（对账按 key 移除重复调度 ⇒ 真的停轮询）；执行侧 `runProjectWatch` 入口闸（写 `watch/info{phase:'skip',skip:'disabled'}` 并空轮），入口闸在 syncing 守卫之前。该入口是定时轮询与 hook 唤醒的唯一汇合点。**设计阶段新发现（D9）**：`enqueueSync` 除 `sync.controller` 三处外还有第四条调用方——`history.service.commits()` 的「读时回源」（`apps/api/src/history/history.service.ts:71`，**读**路径）；停用项目在该分支一并收口（不触发回源同步），否则「停用即不再同步」在第四条路径上漏气。
4. **手动触发 409**：`sync.controller` 的 import/sync/reindex 在 `enqueueSync` **之前**抛 409（项目已停用）。闸门必须落在 controller 三个写接口，**不能放进 `enqueueSync`**（读路径也调它）；`events` 仍可读。
5. **评审超时静默**：加在 `TimeoutProcessor.run` 的 `!row` 与终态两个早退之后——不通知、不升级、不写审计、**绝不改评审状态**。
6. **读侧标注不拦截**：`ProjectViewDto.disabledAt` + MCP `ProjectMeta.disabledAt`（`listProjectMetas` 两个 SQL 分支都补）；检索/浏览/历史/diff/compare 响应逐字不变。
7. **QA 标注**：`QaNoticeKind` 增第三值 `'project-disabled'`（notice data 形状扩为 `{kind, symbol?, disabledAt?}`）；`qa.service` 在项目行读取之后、任何 return 分支之前发 notice（覆盖短路/缓存/未找到/降级/正常五条出口）；web `applyNotice` 改映射表补文案。**不改答案口径**（不往 prompt 追加停用声明）。
8. **web**：详情页停用/恢复入口门控 `isAdmin`（**不是** `canManage`）+ 二次确认（停用用带可选原因的 prompt）+ 顶部「已停用」横幅；列表页**不**把停用塞进 `StatusBadge :status` 的 `status`（那列是同步状态），另加「维护状态」列与默认折叠的「已停用（N）」区。
9. **审计**：`AuditKind` 新增 `'project-admin'`（13 字符 ≤ `sync_events.kind VARCHAR(16)` 上限，免迁移），detail `{action:'disable'|'restore', actor:{id,username,role}, reason?}`，不落任何凭据材料。
10. **边界**：手动「加入评审」（`POST /projects/:id/commits/:rev/review`）不闸——它不跑同步管道、不触碰工作副本、只建评审行。

## 关键取舍与风险

- **闸门在轮次入口** ⇒ 停用瞬间在途的一轮会跑完（含下游影响面/通知/评审）并自行回写终态；只有进程恰好在该轮中途被杀才会留下 `status='syncing'`，而调度已被撤 ⇒ 没有后续轮次做租约接管，唯一自动回收是 worker 启动时的 `reconcileStaleSyncing`。可达但窄，不新增机制，写入文档。
- **停用期间的提交不跳过**：恢复后首轮把 `(last_synced_rev, HEAD]` 当**一个批次**处理，通知/评审一次性涌出。语义正确，但必须在用户手册写明。
- **409 闸门在 controller 层** ⇒ 将来新增「人主动触发同步」的写接口必须同样加闸；`enqueueSync` 本身不加闸（读路径共用）。
- **列表默认折叠** 可能被误读成「项目被删」⇒ 靠「已停用（N）」数字标注与详情页横幅缓解。
- **QA notice 是两端契约**：`QaNoticeKind` 加值 + data 形状扩字段，`qa.service` 与 `qa-view-model.applyNotice` 必须同改；且 notice 允许先于 `meta` 到达，接线测试要钉住。
- **`sync_events.kind` ≤16 字符是无 CHECK 的隐式约束**（溢出会 500）⇒ 新成员取 13 字符的 `'project-admin'`，不取 `'project-lifecycle'`（17）。
- **反面教材不复刻**：`products.status` 有 REST/UI 但无任何执行点；本 change 的每一处状态都对应一个可断言的行为（撤调度、空轮、409、静默）。

## 测试策略

- api 集成（`projects-config.int.spec.ts`）：停用/恢复落库与 `disabledAt` 回显；重复停用不刷新时刻；项目管理员 403 整体拒绝（`disabled_at` 不变）；审计行形状（kind/action/actor/reason）。
- api 集成（`sync-trigger.int.spec.ts`）：三触发 409 且队列无 `project:<id>:sync`；恢复后 202；`events` 仍 200；`GET /projects/:id/commits` 对停用项目 `syncing===false` 且零入队（D9）。
- worker 单元：`reconcileAll` 对停用行不建 `watch:<id>` 且移除既有 key；`runProjectWatch` 空轮 + `skip:'disabled'` 审计 + 零 `sync.process` 调用，且停用优先于 syncing；`TimeoutProcessor.run` 不通知、不写审计、评审状态不变。
- web：`qa-view-model.spec.ts` 新 notice 文案 + notice 先于 meta 仍可渲染；`project-list-wiring.spec.ts` 源码断言（维护状态列、「已停用（N）」折叠、详情页停用按钮 `isAdmin` 门控）。
- 端到端走查（Verify）：真停项目 4/6 → 一个 tick 内 watch 时间线停滞 → 触发同步得 409 → 恢复 → 一个 tick 内恢复轮询。

## Spec Patch

无。3 个 delta spec（kb-admin-management ×2 requirement、commit-watch-notify ×1、code-review-workflow ×1，共 5 requirement / 30 scenario）已覆盖全部新增系统行为；D9 与「手动加入评审不闸」属实现收口与显式边界，不新增或改写需求文本。故 design 阶段不重生成 handoff（`handoff_hash` 不变）。
