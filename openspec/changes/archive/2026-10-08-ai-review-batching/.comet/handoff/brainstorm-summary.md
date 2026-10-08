# Brainstorm Summary

- Change: ai-review-batching
- Date: 2026-09-30
- 状态: 已确认（2026-09-30 用户三问全选推荐项：①A 复用 KB_AI_DIFF_BUDGET ②A ai_batch jsonb 列 ③回写 2 个 Scenario）

## 已核实的事实（设计输入）

- `reviews.ai_state` 为 `varchar(16)` 裸列、无 CHECK/无 PG enum（`packages/db/src/entities/review.entity.ts:18`）⇒ `AI_STATES` 扩展 `'partial'` **零 DB 迁移**。
- `ReviewEntity` 无现成 jsonb 列 ⇒ 批次元数据走 jsonb 列需**新增第 12 个迁移**（additive nullable，安全）。
- `review_comments` 有 `source`('ai'/'human')+`engine` 列，页面按楼层渲染评论流 ⇒ 合成信息行会混进评论流，且 `writeComments` 同引擎整组替换语义会被特判打乱。
- `AiReviewProcessor.run()` 幂等闸只认 `done`（`ai-review.processor.ts:120`）⇒ `partial` 必须纳入幂等早退。
- `writeComments(reviewId, engine, findings)`：事务内先 DELETE 同引擎 AI 评论再逐条 insert——分批下「收集全部成功批 findings 后一次写入」可原样复用整组替换语义。
- llm-rag 行号锚定按 `input.diff` 的变更区间校验 ⇒ 每批只带本批文件时锚定天然正确。
- `KB_AI_DIFF_BUDGET` → `cfg.ai.diffBudget`（`packages/shared/src/config.ts:161`，`budgetFromEnv` 非法/负值回退 4096），EngineRegistry 同源喂两引擎（注释明言「两个引擎对同一份 diff 必须给出一致的截断」）。
- `AI_LOCK_MS = 15min`（`ai-review-worker.service.ts:39`）+ BullMQ 锁自动续约 ⇒ 长任务不受锁硬上限；job `attempts: 3`（api 入队侧）。
- `ReviewDetailView` 已回传 `aiState/aiEngine/aiError` ⇒ 批次摘要字段是自然延伸；`AI_STATE_LABELS` 字典渲染，加 `partial` 标签成本一行。
- `flattenDiff`（`packages/kb-core/src/budget.ts:47`）：push 成本 = 文本长度 + 换行分隔 1，装不下即弃尾 + TRUNCATION_MARK。

## 设计方案（分节，候选项见下）

### 1. 分批决策与数据流
- 度量：每文件摊平成本（与 flattenDiff 同一成本模型）+ 文件间分隔；总量 ≤ `diffBudget` ⇒ 走现状单次路径（零改动）；超 ⇒ 分批。
- 装箱：path 字典序排序后贪心装（同目录天然相邻同批）；单文件超预算 ⇒ 独占一批，批内由 flattenDiff 兜底截断并记入 `oversized`；批数超上限 ⇒ 保留前 N 批（字典序前缀，确定性），尾部文件进 `uncovered`。
- 逐批调用同一 reviewer 实例（probe/回退逻辑每 run 一次不变）；每批 ReviewInput = {diff: 本批文件, impact: 按本批 path 过滤 files, context: 每批独立检索, projectId}。
- 合并：成功批 findings 按批序 concat，**收尾一次** `writeComments`（保住整组替换语义）；中途崩溃由 BullMQ job 重试整体重跑（与现状同构）。

### 2. 状态与失败语义
- 全部成功=`done`；部分失败=`partial`（成功批意见照常落库，`ai_error` 记「第 x/N 批失败：…」）；全部失败=`unavailable`（现有 `degrade` 三段收口不变）。
- `partial` 收口：markPartial（状态+ai_error+ai_batch）→ 日志+审计（不去重）；**不发 alert 站内信**（只有全部失败才告警，避免长尾刷屏）。
- 幂等闸扩展：`ai_state IN ('done','partial')` 且非 force ⇒ 早退；force 重跑按引擎整组替换并重算批次。
- 每批失败沿用引擎内部既有重试（两引擎各自 ×2），编排层不额外重试。

### 3. 批次元数据（候选②待定）
- 候选 A（推荐）：`reviews.ai_batch` jsonb 可空列，迁移 1760000000012（additive nullable）。形状 `{batched, threshold, batches, succeeded, failed:[{index,error}], uncovered:[paths], oversized:[paths]}`；单次路径写 NULL。api `ReviewDetailView.review` 增 `aiBatch`。**代价：本 change 有迁移 ⇒ 服务器部署须重跑 migrate**（与上一 change「零新迁移」相反，须更新部署口径与 memory）。
- 候选 B：合成 review_comments 信息行——零迁移但污染评论楼层流、writeComments 替换语义要特判、aiCommentCount 口径被搅乱，弃。

### 4. web 提示
- 列表：`AI_STATE_LABELS` 加 `partial: '部分完成'`。
- 详情：`aiBatch` 存在且 batched 时 AI 区顶部提示条「本提交改动较大，AI 分 N 批评审（M/N 批成功；X 个文件未覆盖）」。

### 5. 配置面
- 候选①A（推荐）：`KB_AI_DIFF_BUDGET` 语义升级为单批阈值（复用变量，两引擎同源一致，compose 白名单已有）；批内仍以该预算兜底截断。
- 候选①B：新增 `KB_AI_BATCH_DIFF_BUDGET`（双阈值两处真源、白名单要追加，弃）。
- 新变量 `KB_AI_REVIEW_MAX_BATCHES`（默认 4，`positiveFromEnv` 口径，.env + compose 白名单 + deploy.md 变量表）。

### 6. 时长与并发（已分析，无需用户决策）
- claude-headless：4 批 × ~165s ≈ 11min（典型）；引擎内重试最坏 4×2×165s ≈ 22min。AI_LOCK_MS=15min 自动续约不受影响；ai-review 队列 concurrency=1 ⇒ 后续 AI 初审排队延迟，AI 初审不在评审关键路径上，可接受。批数上限正是该时长的兜底。

### 7. 落点细化（对 tasks.md 的实现级细化，不改范围）
- 装箱纯函数 `splitIntoBatches(files, budgetChars, maxBatches)` 落 `packages/kb-core/src/budget.ts`（与 flattenDiff 成本模型同源），worker 侧经既有 `apps/worker/src/ai/budget.ts` shim 引用；`packages/shared` 只扩 `AI_STATES` 与 `AiBatchSummary` 类型。
- 任务 7 回归口径：`pnpm -r build` + `pnpm test:unit` + 大提交（r4161 量级）dev 验证。

### 8. 测试策略
- kb-core 单测：splitIntoBatches（同目录同批/单文件超预算独占/达上限 uncovered 尾部/不超阈值单批/确定性顺序/边界恰好装满）；「总量≤预算 ⇒ flatten 全量无 TRUNCATION_MARK」不变式。
- worker 单测（ai-review.processor.spec.ts 扩展）：假引擎按批成功/失败矩阵 → done/partial/unavailable；partial 幂等早退；force 重跑整组替换；ai_batch 摘要落库；uncovered 记录；全部失败告警口径不变。
- api 单测：ReviewDetailView 序列化 aiBatch（含 NULL）。
- web：标签字典 + 详情提示条（按既有视图测试模式，轻量）。

## 关键取舍与风险

- **取舍**：收尾一次落库（非逐批流式）——换 job 重试语义干净 + 整组替换复用，代价是中途崩溃丢已成功批（BullMQ 重跑补齐，与现状同构）。
- **取舍**：每批独立 contextProvider 调用（4 次检索 vs 现在 1 次）——worker 侧串行、可接受。
- **风险**：jsonb 列引入迁移 ⇒ 服务器部署流程从「零迁移」变「须跑 migrate」（部署文档与 memory 须同步，防漏跑）。
- **风险**：`KB_AI_DIFF_BUDGET=0`（合法「关闭」值）在分批语义下退化为「全部文件 oversized→独占批→4 批上限」——行为有定义但无意义，文档标注即可。

## Spec Patch 候选（待用户确认后回写 delta spec）

1. MODIFIED「AI 意见的边界」补 1 个 Scenario：部分完成后手动重跑 ⇒ 该引擎旧意见整组替换、批次与状态按本次重跑重新计算。
2. ADDED「大提交分批评审」补 1 个 Scenario：单批阈值沿用 `KB_AI_DIFF_BUDGET`（运维调整该值即调整单批阈值；语义从截断上限升级为单批上限）。

## 测试策略

（见上文第 8 节）

## 用户确认结果（2026-09-30）

- ① 阈值口径：**A 复用 `KB_AI_DIFF_BUDGET`**（语义升级为单批上限，两引擎同源一致，compose 白名单已有）。
- ② 元数据落点：**A `reviews.ai_batch` jsonb 可空列**（迁移 1760000000012；服务器部署 load 后必须重跑 migrate）。
- ③ Spec Patch：**回写 2 个 Scenario**（partial 手动重跑整组替换；单批阈值沿用 KB_AI_DIFF_BUDGET）。
