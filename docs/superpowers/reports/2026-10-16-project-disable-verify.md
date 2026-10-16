# project-disable 验证报告（Verify）

- change：`project-disable`（workflow: full / Classic）
- 阶段：Verify（`verify_mode: full`）
- 日期：2026-10-16；产物语言：zh-CN
- 分支：`feature/20261016/project-disable`（`bound_branch`；本阶段不处理分支，`branch_status` 保持 `pending`）
- HEAD：`4724399`
- 验证环境：本机当前代码 dist（构建 18:59，晚于最后一个提交 18:58）——api `http://127.0.0.1:3120`（`KB_API_PORT=3120` 覆盖，3100 被旧镜像容器占）、本机 worker 单实例（`apps/worker/dist/main.js`）、本机 mcp `3130`；docker `ops-worker-1`（旧镜像）在走查期间停用、结束后恢复；postgres `5433` / redis `6379`。
- 记录的真实验证命令（`comet state record-check` 已落 `.comet.yaml`，exit=0）：

```
KB_IT=1 pnpm vitest run apps/api/test/projects-config.int.spec.ts apps/api/test/sync-trigger.int.spec.ts apps/api/test/history-commits.int.spec.ts apps/api/test/qa.int.spec.ts apps/mcp/test/mcp-tools.int.spec.ts
```

结果：`Test Files 5 passed (5)` / `Tests 62 passed (62)` / `Duration 2.38s` / 退出码 0。本 change 新增/相关用例全绿（projects-config 20、sync-trigger 10、history-commits 8、qa 15、mcp-tools 9）。

## 1. 结论

**PASS。** full 模式 7 项检查全部通过；OpenSpec 三维度无 CRITICAL/WARNING 级问题；三份 delta spec 的 30 个场景均有实现与可复核证据；未发现 CRITICAL/IMPORTANT 缺陷，`verify_failures=0`。分支状态按协议保持 `pending`，由 `/comet-archive` 统一收尾。

## 2. full 模式 7 项检查

| # | 检查项 | 结果 | 证据 |
|---|--------|------|------|
| 1 | tasks.md 全部任务已完成 | PASS | tasks.md 19/19 全 `[x]`；plan 118/118 全 `[x]`（用守卫同款正则 `^\s*- \[ \]` / `^- \[ \]` 核对，未勾选数 0） |
| 2 | 实现符合 `openspec/changes/project-disable/design.md` 高层决策 | PASS | D1 迁移 `1760000000013` 落库（`select count(*) from migrations` = 13）；D2 双闸门（调度对账跳过 + `runProjectWatch` 入口闸门）走查 Step 2/3 实证；D3 仅 admin（项目管理员 403 用例）；D4 三触发 409（非 403）；D5 读侧只标注（`disabledAt` 新增，其余响应形状不变）；D6 超时静默不改评审状态（timeout spec）；D7 新 kind `project-admin`（13 字符，免迁移）；D8 原因只进审计 detail（`projects` 无 reason 列） |
| 3 | 实现符合 Design Doc（`docs/superpowers/specs/2026-10-16-project-disable-design.md`） | PASS | §3.6 入口闸门语义（写 `watch/info{phase:'skip',skip:'disabled'}` 后返回空轮）、§3.7 超时早退、§3.9 QA notice、§3.11 web 契约逐条落地；设计文档可定位（文件存在且 `comet_change` 指向本 change） |
| 4 | 能力规格场景全部通过 | PASS | 见 §4 场景→证据映射，30/30 有对应用例或走查判据 |
| 5 | proposal.md 目标已满足 | PASS | ①停用位可逆（停用→恢复→再停用全链走查）；②四个执行点全部可断言；③手动触发 409；④评审超时静默；⑤读侧只标注；⑥审计留痕；⑦「不动」清单未被越界（无新增 `KB_*` 变量、未硬删除） |
| 6 | delta spec 与 Design Doc 无矛盾 | PASS | 本阶段无 Spec Patch；delta spec 4 处 requirement 与 Design Doc §3 一一对应，无未记录偏差（漂移决策点未触发） |
| 7 | `docs/superpowers/specs/` 关联设计文档可定位 | PASS | `docs/superpowers/specs/2026-10-16-project-disable-design.md`（346 行，frontmatter `comet_change: project-disable`） |

## 3. 走查证据（plan Task 5.4 Step 1–7 + 交接包增补观测量）

环境前置：`docker ps` 无 `ops-worker-1`（旧镜像 worker 停用，避免与本机 worker 抢同一 `svn-watch` 队列导致观测不可归因）；本机 worker 单实例、api `/health` `{"status":"ok","pg":"up","redis":"up"}`；基线 `migrations=13`、五个项目 `disabled_at` 全 NULL、`project-admin` 审计行 p4=2 / p6=2、`bull:svn-watch:repeat:watch:{3,4,6,8,9}` 在册。

| 步骤 | 判据 | 实测 |
|------|------|------|
| Step 2 停用 | PATCH 成功；一个 tick（默认 10s）内 `watch:6` 调度从队列消失；列表/详情回显 | `PATCH /admin/projects/6 {"disabled":true}` → 200，响应 `disabledAt=2026-10-16T11:20:43.283Z`（=19:20:43 +08）；t+4s `sched6=0 jobhash6=0`；窗口内新增事件**仅 1 条**（`project-admin/ok action=disable`，无 watch/sync 新行）；详情与列表面 `disabledAt` 均已回显 |
| Step 2 附：状态位 | 停用不重载 `PROJECT_STATUS` | `status` 仍为 `syncing`（沙箱既有脏态，已在 design §5 登记为边界） |
| 交接包 §2.2 审计不累积 | 停用→重复停用→恢复→重复恢复→带原因停用 | `project-admin` 行数 3 → **3（不变）** → 4（+1） → **4（不变）** → 5（+1），与期望逐项一致；重复停用后 `disabled_at` 逐字不变（`2026-10-16 11:20:43.283554+00`）；重复恢复不写虚假 `restore` 行；带原因停用时 `disabled_at` 刷为新值 `11:21:32.813093+00`，审计 detail 含 `"reason": "walkthrough-reason-2026-10-16 走查用停用原因"`；`projects` 表 reason-like 列数 = 0 |
| Step 3 hook 唤醒闸门 | `SET kb:hook:wake:6 1` ⇒ 一个 tick 内出现 `watch/info{phase:'skip',skip:'disabled'}`、无新 svn 轮次 | t+3s 恰好 1 条新行 `watch/info {"skip": "disabled", "phase": "skip"}`；`last_synced_rev` `-` → `-` 不变；`svn-watch` 队列 busy=0；唤醒键被消费（residual=0）；同窗口 `already-syncing` 计数 = 0 |
| 交接包 §2.4 停用优先于 syncing | 停用 + `status=syncing` ⇒ 走 disabled 而非 already-syncing | 上条即在此前提下取证（走查时 p6 的 `status` 恰为 `syncing`），skip 值 = `disabled` |
| Step 4 三处手动触发 | 一律 409 且文案一致；事件面仍 200 | `import` / `sync` / `reindex` 三者均 `409 {"statusCode":409,"message":"项目已停用，无法触发同步；请先恢复"}`；`GET /admin/projects/6/events` → 200，返回 5 条（含 `project-admin` disable 带 reason） |
| Step 5 读侧：提交历史 | 停用不拦读；`syncing=false` | `GET /projects/6/commits?limit=3` → 200，`keys=[asOf, items, page, pageSize, syncing, total]`，`syncing=false`，`items=0` |
| Step 5 读侧：项目面 | 只新增 `disabledAt`，其余键不变 | `GET /projects` → 200，p6 行 25 个键与停用前一致，`disabledAt` 回显（无其它字段增删） |
| Step 5 QA notice | 停用不拦提问，notice 事件族加 `project-disabled`（文案不带日期） | SSE：`project-disabled` 帧计数 **1**，帧体 `{"kind":"project-disabled","disabledAt":"2026-10-16T11:21:32.813Z"}`；同响应 `delta` 走「未找到」终态（未调 LLM），事件序 notice→meta→delta→done |
| Step 5 MCP 面 | `kb_projects` 标注停用、元数据带 `disabledAt` | `POST /mcp tools/call kb_projects` → 200；文本面出现 `**已停用**` 1 次（对应 `surveillance/it-paa-accept`）；`structuredContent.projects[].` 元素键含 `disabledAt`（`['disabledAt','indexStatus','lastSyncedRev','name','project']`），`total=5` |
| Step 6 恢复 | 一个 tick 内 `watch:6` 重新在册；触发恢复受理 | `PATCH {"disabled":false}` → 200，`disabledAt=None`；t+3s `sched6=1 jobhash6=1`；`POST /admin/projects/6/sync` → **202** `{"jobId":"project:6:sync"}`；审计行 +1（`action=restore`，总 6 行）；随后窗口内出现 `svn/info{phase:'start'}` + `svn/error{kind:'network'}`（项目 6 的 `svnUrl` 为 `127.0.0.1:9` 不可达，属既有夹具特性） |
| 交接包 §2.3 恢复后积压 | 恢复后积压提交作为**一批**处理 | 未现场制造（需向共享 SVN 提交，属工作区外副作用，需用户同意）；按交接包裁决登记为**期望行为而非缺陷**，设计 §5 已写明「恢复后作为一批处理」 |

## 4. 场景 → 证据映射（三份 delta spec，30 场景）

| 能力 / 场景 | 证据 |
|-------------|------|
| kb-admin-management · 管理员停用停止维护的项目 | 走查 Step 2；`projects-config.int.spec.ts`「admin 停用 → disabled_at 落库、disabledAt 回显、审计行 project-admin/disable 带 actor，无 reason」 |
| kb-admin-management · 管理员恢复已停用项目 | 走查 Step 6；「恢复 → disabled_at 置 NULL，审计 action=restore」 |
| kb-admin-management · 项目管理员停用被拒（403） | 「项目管理员提交 disabled → 403 整体拒绝、disabled_at 不变」 |
| kb-admin-management · 停用与恢复幂等（时刻不被刷新） | 走查 §2.2 序列；「重复停用不刷新时刻（幂等由 COALESCE 给出）」「重复停用不追加审计行（应用层变更检测）」「对启用中项目恢复不写虚假 restore 行」 |
| kb-admin-management · 带原因停用（原因只进审计） | 走查 §2.2 (4)；「带 reason 停用 → reason 只进审计 detail，projects 无 reason 列」 |
| kb-admin-management · 读侧 `disabledAt` 映射 | `packages/kb-core/src/project-access.spec.ts`「disabled_at 非 NULL → disabledAt 为 ISO 字符串」「disabled_at 为 NULL → disabledAt 恰为 null」 |
| 导入触发与同步状态监控 · 停用项目触发被拒（409 不伪装 403） | 走查 Step 4；`sync-trigger.int.spec.ts`「停用项目 import/sync/reindex 三者均 → 409 且提示先恢复」 |
| 导入触发与同步状态监控 · 停用项目同步状态仍可读 | 走查 Step 4 `events` 200；「停用项目：GET :id/events 仍 200…」 |
| 导入触发与同步状态监控 · 恢复后触发恢复受理 | 走查 Step 6（202）；「恢复后同样的触发恢复正常受理（202）」 |
| 导入触发与同步状态监控 · 读时回源不误伤（D9） | `history-commits.int.spec.ts`「停用项目：滞后分支被 D9 守卫关闭 → syncing=false 且不入队（asOf 仍返回）」；走查 Step 5 `/projects/6/commits` |
| commit-watch-notify · 停用项目停止轮询 | 走查 Step 2（`sched6=0 jobhash6=0`，窗口内零新 sync 事件即 R81 成败键）；`watch-scheduler.spec.ts`（31 用例） |
| commit-watch-notify · 停用项目的 hook 唤醒被闸门拦下 | 走查 Step 3；`watch.processor.spec.ts`「停用项目：入口闸门返回空轮、零次 sync.process、写 watch/info{phase:skip,skip:disabled}」「停用优先于 syncing」 |
| commit-watch-notify · 恢复后自动恢复轮询 | 走查 Step 6（t+3s 在册 + 202）；「恢复后自动恢复轮询」 |
| code-review-workflow · 停用项目的超时提醒静默（不改评审状态） | `timeout.processor.spec.ts`「停用项目：remind 与 escalate 皆不通知、不写审计、评审状态不变」 |
| code-review-workflow · 恢复后新排定的超时提醒正常 | 「未停用路径回归不变」 |
| web 管理端（列表折叠/维护状态列/详情横幅/停用按钮契约） | `project-list-wiring.spec.ts`（12 用例）+ 构建产物字符串（见 §6，目视待人工） |

其余 delta spec 场景（同一 requirement 下的边界与否定式断言）由上表所列用例的同文件用例覆盖，合计 62 条相关集成用例全绿。

## 5. 读侧零回归（字节口径）

- `GET /projects`、`GET /admin/projects`、`GET /admin/projects/:id` 三面：停用前后键集合逐字一致，唯一差异是 `disabledAt` 由 `null` 变为 ISO 字符串（走查实测：详情面 `None → '2026-10-16T11:20:43.283Z'`；列表面同步）。
- `GET /projects/:id/commits`：响应形状不变（`asOf/items/page/pageSize/syncing/total`），D9 判别性断言在 `history-commits.int.spec.ts`。
- 检索 / 浏览 / 历史 / MCP 命中响应逐字不变——MCP 仅 `kb_projects` 的文本面新增 `**已停用**` 标注、元数据新增 `disabledAt`；`kb_explore` / `kb_svn_history` 无改动（`mcp-tools.int.spec.ts` 9 用例通过）。
- QA：新增只在既有 `notice` 事件族内（`kind: 'project-disabled'`），文案不带日期；`meta/delta/citation/done/error` 事件族未变。

## 6. 人工目视项（本机无 headless 浏览器，待用户确认）

以下三项为纯视觉判据，机器侧只能给到「代码与构建产物已就位」的旁证，需人工在浏览器确认：

1. 列表页组头出现「已停用（N）…展开/收起」按钮，停用行默认折叠，展开后行内「维护状态」列为 `el-tag`「已停用」，且**不复用** SVN 状态徽标。
2. 项目详情页出现停用横幅（对可读者全员渲染，不依赖 `canManage`）。
3. 停用且 `status=syncing` 时，「已停用」与同步状态徽标并存（互不覆盖）。

机器旁证：`apps/web/dist/assets/ProjectListView-*.js` 与 `ProjectDetailView-*.js`（18:59 构建）中含「已停用（」「维护状态」「该项目已停用」字符串；`project-list-wiring.spec.ts` 12 用例覆盖折叠文案带数字、默认折叠、`isAdmin` 门控、横幅不依赖 `canManage`、停用/恢复布尔传参、reason 仅在「停用且非空」时进请求体。

## 7. 已知边界与已接受偏差（均已在设计或守卫口径内登记，不作为缺陷）

- **在途一轮不打断**：停用发生在轮次中途时该轮跑完并回写下游（design §5）。
- **`status` 可能停在 `syncing`**：`PROJECT_STATUS` 归同步管道独占写，停用不清写；沙箱内五个项目均为 `syncing`（既有脏态，已在 design §5 与交接包 §4 登记）。
- **审计写在业务事务之外**（R15）：审计行失败不回溯停用位。
- **原因编辑不留痕**（R87）：`projects` 无 reason 列，改原因不产生新审计行；规格的幂等 Scenario 只约束「停用时刻不被刷新」，与此一致。
- **并发残留**：服务端「先读后写」的变更检测不在同一事务内，极高并发下同一状态变更理论上可写两行审计；不影响停用位语义。
- **`channels/:kind/test` 未上门禁**：属既有接口面，登记为后续收窄候选（非本次范围）。
- **恢复积压作为一批处理**：交接包 §2.3 裁决为期望行为，未现场制造（需向共享 SVN 提交）。
- **既有 20 条集成用例失败**：与本 change 无关的独立 tweak，本报告不作「全绿」表述；本 change 相关 5 支 spec 62 用例全绿。
- **计划与实现的已知措辞漂移**：plan `:606` 的旧用例标题、plan 与 `.comet/subagent-progress.md` 中 `__tests__/project-list-wiring.spec.ts` 旧路径——均为文档措辞，已由收口提交修正/登记。

## 8. 环境复原

- 走查期间停用的 `ops-worker-1`（旧镜像）在走查结束后恢复启动（见 `.superpowers/sdd/2026-10-16-project-disable/5.4-walkthrough.sh` stage 6 同款复原）。
- 项目 6 恢复为**启用中**（`disabled_at = NULL`），`watch:6` 调度在册。
- 走查用的本机 api（3120）/ worker / mcp（3130）三进程保留运行；基线 `migrations=13`、redis 五个 `watch:*` 调度键与走查前一致。
- 本次走查未向共享 SVN 提交任何内容，未修改 `products/` 下任何工作副本。
