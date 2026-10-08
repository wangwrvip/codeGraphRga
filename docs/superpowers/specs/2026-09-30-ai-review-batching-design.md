---
archived-with: 2026-10-08-ai-review-batching
status: final
---
# ai-review-batching 技术设计（Design Doc）

---
comet_change: ai-review-batching
role: technical-design
canonical_spec: openspec
---

> 本文是对 open 阶段 `design.md` 高层框架的深度技术细化（brainstorming 2026-09-30 确认稿）。
> 需求事实源是 delta spec：`openspec/changes/ai-review-batching/specs/ai-reviewer/spec.md`（10 个验收场景：原有 8 + Spec Patch 回写 2）。
> 用户已拍板：①单批阈值复用 `KB_AI_DIFF_BUDGET`（语义升级）②批次元数据落 `reviews.ai_batch` jsonb 列 ③Spec Patch 已回写。

## 1. 背景与目标

AI 初审对单次引擎调用的 prompt 有预算上限：`KB_AI_DIFF_BUDGET`=4096 字符装不下即弃后续全部（`flattenDiff`）、`KB_AI_IMPACT_BUDGET`=8192 超限清调用方列。大提交（实测 r4161 单笔 2059 文件 / 17.5MB diff）的 AI 意见覆盖面极低乃至名存实亡。本 change 把「单次调用 + 预算截断」升级为「超阈值分批多次调用 + 合并意见」，小提交零影响，大提交页面明示覆盖范围。

非目标（沿 proposal）：不改引擎内部实现与 `review()` 接口、不改 argv 传参方式、不做批次实时进度推送、不动通知/评审流转/人工评审路径。

## 2. 总体架构与数据流

```
AiReviewProcessor.run(reviewId)
  │  （幂等闸 / 启用检查 / probe+引擎回退 —— 全部不变，probe 每 run 一次）
  ▼
loadDiff → DiffFile[]（结构化，cached-first）
  │
  ├─ 摊平总量 ≤ diffBudget ──▶ 现状单次路径（代码路径零改动）
  │
  └─ 超 ──▶ splitIntoBatches(files, diffBudget, maxBatches)   [kb-core 纯函数]
        │     返回 { batches: DiffFile[][], uncovered: string[] }
        ▼
      for 批 in batches：
        input = { diff: 批, impact: 按批 path 过滤 files, context: contextProvider(批输入), projectId }
        reviewer.review(input)          ← 引擎接口不变，同一 reviewer 实例跨批复用
        成功 → findings 并入；失败 → 记 failed[index]，继续下一批（编排层不额外重试）
        ▼
      合并落库（一次 writeComments，同引擎整组替换）
      终态：全成功 done / 有失败 partial / 全失败 unavailable（现有 degrade 收口）
      ai_batch jsonb 摘要 + ai_state + ai_error 落 reviews 行
```

## 3. 装箱纯函数 `splitIntoBatches`

**落点**：`packages/kb-core/src/budget.ts`（与 `flattenDiff` 成本模型同源；worker 侧经既有 `apps/worker/src/ai/budget.ts` shim 引用）。`packages/shared` 只扩 `AI_STATES` 与 `AiBatchSummary` 类型（api/web 两侧消费）。*——这是对 tasks.md 任务 1 的实现级细化：装箱函数不在 shared，在 kb-core。*

**签名**：

```ts
function splitIntoBatches(
  files: DiffFile[],
  budgetChars: number,   // = cfg.ai.diffBudget（KB_AI_DIFF_BUDGET）
  maxBatches: number,    // = cfg.ai.reviewMaxBatches（KB_AI_REVIEW_MAX_BATCHES，默认 4）
): { batches: DiffFile[][]; uncovered: string[] }
```

**算法**：

1. **度量**：每文件成本 = `flattenDiff([file], Infinity).length + 1`（+1 = 文件间换行分隔）——与 `flattenDiff` 的 push 成本模型（文本长 + 分隔 1）一致。不变式：**Σ 成本 ≤ budgetChars ⇒ 全量 flatten 无 TRUNCATION_MARK**（单测钉住）。总量不超阈值时编排层直接走单次路径，根本不进本函数。
2. **排序**：path 字典序（codepoint 排序，确定性；同目录文件天然相邻 ⇒ 同批，满足「头文件+实现文件同批」）。
3. **贪心装箱**：顺序遍历，当前批 `used + cost(file) ≤ budgetChars` 则装入，否则封批开新批。
4. **单文件超预算**：独占一批（`used=0` 也装不下时照样开批装入），批内由引擎侧 `flattenDiff(batch, budget)` 兜底截断（带 TRUNCATION_MARK），路径记入摘要 `oversized`。「被截断地看了」≠「未覆盖」，不进 uncovered。
5. **批数上限**：装箱结果批数 > maxBatches 时保留**前 maxBatches 批**（字典序前缀，确定可复现），其余文件路径进 `uncovered`，静默丢弃被禁止——摘要与页面都可见。

**边界**：`budgetChars=0`（合法「关闭 diff 段」值）⇒ 每文件 oversized 独占批 → 受 maxBatches 兜住，行为有定义（文档标注该组合无意义即可，不特判）。

## 4. 编排层改造（`apps/worker/src/ai/ai-review.processor.ts`）

### 4.1 分批决策点

`run()` 在 `loadDiff` 之后、构造 `ReviewInput` 之前插桩：算摊平总量（复用同一度量函数），≤ `cfg.ai.diffBudget` 走现状代码路径（逐行不动）；否则进入分批循环。**小提交零影响由代码路径分离保证，不靠运行时等价。**

### 4.2 逐批循环与切片跟随

- 每批 `ReviewInput`：
  - `diff`：本批文件；
  - `impact`：`row.impact.files` 按本批 path 集合过滤（`CommitImpact.files` 天然按文件组织；过滤后为空则透传原 unavailable/空形态）；
  - `context`：`contextProvider(批输入, workdir)` **每批独立调用**（检索随批内 diff 自然聚焦；4 次检索 vs 现在 1 次，worker 串行可接受；`contextProvider` 抛错沿用引擎内「warn + 空上下文继续」）；
  - 每批内 `KB_AI_IMPACT_BUDGET`/`KB_AI_CONTEXT_BUDGET`/`KB_AI_OUTPUT_BUDGET_TOKENS`/`KB_AI_REQUEST_TIMEOUT_MS` 预算口径不变（每批各享全额，是分批的固有含义）。
- 同一 `reviewer` 实例跨批调用（probe/引擎回退每 run 一次的语义不变）；llm-rag 行号锚定以 `input.diff`（=本批）校验，天然正确。
- 批失败（`review()` 抛错）：记 `failed.push({index, error 前 200 字符})`，**继续下一批**——引擎内部既有重试（两引擎各 ×2）已在引擎里做，编排层不重试整批。

### 4.3 合并与落库

- 成功批 findings 按批序 concat，**收尾一次** `writeComments(reviewId, engine, merged)`——事务内同引擎整组替换语义原样复用；force 重跑替换、双引擎并存语义全部不变。
- **取舍**：不做逐批流式落库。job 中途崩溃（进程级）时已成功批不落库，由 BullMQ job 重试（api 入队 `attempts: 3`）整体重跑补齐——与现状 all-or-nothing 同构，换幂等与替换语义零特判。

### 4.4 终态与收口

| 终局 | ai_state | 意见 | ai_error | 告警 |
|---|---|---|---|---|
| 单次路径成功 | done（现状） | 落库 | NULL | 无 |
| 分批全成功 | done | 合并落库 | NULL | 无 |
| 分批部分失败 | **partial（新）** | 成功批合并落库 | 「第 x/N 批失败：…」（多批失败拼接，截 AI_ERROR_MAX） | 无 alert；logWarn + 审计（不去重） |
| 分批全失败 | unavailable（现状） | 不落 | 首个错误 | 现有 `degrade` 三段收口原样（去重告警 + 不去重审计） |

- **幂等闸扩展**（`run()` 入口）：`ai_state ∈ {done, partial}` 且非 `force` ⇒ 早退（partial 早退时回报已有条数与 state）。
- `markPartial(reviewId, error, batchSummary)`：`UPDATE reviews SET ai_state='partial', ai_error=$2, ai_batch=$3 WHERE id=$1`；`markDone` 在分批路径补写 `ai_batch`（单次路径写 NULL，旧行天然 NULL）。
- partial **不发 alert 站内信**：只有全部失败才告警（`degrade` 的既有语义）；partial 属「评审增强面部分降级」，日志 `[ai]` + 审计 `kind='ai', status='error', detail={reason:'ai-review-partial', reviewId, batches, failed}` 已可排查。
- `AiReviewResult` 扩展 `{ state: 'done'|'unavailable'|'partial', findings, error?, batches? }`（partial 也是合法回执，job 层不需要新分支）。

## 5. 状态与批次元数据

### 5.1 `AI_STATES` 扩展（`packages/shared/src/constants.ts:88`）

追加 `'partial'`。**零 DB 迁移**：`reviews.ai_state` 是 `varchar(16)` 裸列（`review.entity.ts:18`，无 CHECK/无 PG enum），'partial' 7 字符。entity 的 `AiState` 类型随 shared 联合类型自动收窄。

### 5.2 `reviews.ai_batch` jsonb 列（**新迁移 1760000000012**）

```ts
// review.entity.ts 追加
@Column({ name: 'ai_batch', type: 'jsonb', nullable: true }) aiBatch!: AiBatchSummary | null;
```

**`AiBatchSummary`**（`packages/shared` 定义，api/web/worker 三面共用）：

```ts
interface AiBatchFailedBatch { index: number; error: string }   // index 0-based 批序
interface AiBatchSummary {
  threshold: number        // 本次使用的单批阈值（快照，便于回溯当时配置）
  maxBatches: number       // 同上
  batches: number          // 实际执行的批数（≤ maxBatches）
  succeeded: number        // 成功批数
  failed: AiBatchFailedBatch[]
  uncovered: string[]      // 超批数上限未评审的文件路径（字典序）
  oversized: string[]      // 单文件超预算、批内被截断评审的路径
}
```

迁移：additive nullable jsonb，对存量行安全（全 NULL）；**这是本 change 唯一迁移，部署侧 load 新镜像后必须重跑 migrate**（与上一 change「零新迁移勿重跑」相反，见 §11）。

### 5.3 api 回传

`ReviewDetailView.review` 增加 `aiBatch: AiBatchSummary | null`（与 `aiState/aiEngine/aiError` 并排，序列化一行改动）；列表接口不加（列表只需 `aiState` 出 partial 标签）。

## 6. 配置面

| 变量 | 语义 | 默认 | 解析口径 |
|---|---|---|---|
| `KB_AI_DIFF_BUDGET` | **语义升级**：diff 截断上限 → **单批阈值**（批内仍兜底截断） | 4096 | 现有 `budgetFromEnv` 不动 |
| `KB_AI_REVIEW_MAX_BATCHES` | **新增**：批数上限 | 4 | `positiveFromEnv`（0/负/非法回退 4——上限没有「0=关闭」语义） |

- 落点：`PlatformConfig.ai` 增 `reviewMaxBatches`；`loadPlatformConfig` 读 env。
- **compose 白名单必须追加 `KB_AI_REVIEW_MAX_BATCHES`**（compose 是显式白名单，不追加容器收不到——既有教训）；`KB_AI_DIFF_BUDGET` 已在白名单。
- `deploy.md` 变量表登记新变量 + `KB_AI_DIFF_BUDGET` 行改注释为「单批阈值（超限分批评审）」。

## 7. web 展示

- 列表（`ReviewListView.vue`）：`AI_STATE_LABELS` 加 `partial: '部分完成'`（字典渲染 + `?? s` 兜底已就绪，一行）。
- 详情页 AI 区顶部提示条（`aiBatch` 非空时）：
  - 全成功：`本提交改动较大，AI 分 N 批评审`（有 uncovered 时追加 `，X 个文件未覆盖`）；
  - partial：`AI 分 N 批评审，M/N 批成功（X 个文件未覆盖）`；
  - oversized 非空时追加一句 `其中 K 个超大文件内容有截断`。
- `ai_state='partial'` 的 AI 区状态标签同步「部分完成」。

## 8. 时长与并发分析

- **claude-headless**：每批一次 `claude -p` ~165s；4 批典型 ~11min；引擎内重试 ×2 最坏 4×2×165s ≈ 22min。
- `AI_LOCK_MS = 15min` 是 BullMQ worker 锁，随进程心跳自动续约——**不是任务时长硬上限**，22min 任务不受影响。
- ai-review 队列 `concurrency=1`：长任务期间后续 AI 初审排队等待。AI 初审不在评审关键路径（评审建单/流转/人工终审不依赖它），延迟可接受；批数上限（默认 4）正是对时长与 token 成本的兜底。
- E2BIG：argv 131,072 字节是单次调用上限；分批后单批 diff ≤ 4096 字符量级，prompt 远离上限（proposal 非目标里「不做 argv 根治」的前提因此成立）。

## 9. 错误处理与边界

| 边界 | 行为 |
|---|---|
| 单文件 diff 超单批预算 | 独占一批，引擎内 flattenDiff 截断 + TRUNCATION_MARK；路径进 `oversized`，不进 uncovered |
| 批数超上限 | 保留字典序前 maxBatches 批，尾部进 `uncovered`；页面明示，不静默丢 |
| 首批即失败后续全成功 | partial（failed=[{index:0}]），语义与中间批失败一致 |
| 分批中途进程崩溃 | 已成功批不落库；BullMQ job 重试（attempts:3）整体重跑；无半写状态（writeComments 事务 + 收尾一次落库） |
| `impact=NULL` | 现状透传合成 unavailable 形态，分批仅过滤 files 数组，不变 |
| contextProvider 每批抛错 | 引擎内既有 warn + 空上下文继续（每批独立降级） |
| force 重跑 partial | 幂等闸放行 → 整组替换 → 批次/状态按本次重算（Spec Patch 场景 ①） |
| 存量 reviews 行 | `ai_batch` NULL；web 判空不渲染提示条；`ai_state` 无历史 partial 值 |
| `KB_AI_DIFF_BUDGET=0` | 每文件 oversized 独占批 → maxBatches 兜住；行为有定义，文档标注无意义组合 |
| 双引擎并存 | 分批评审对两引擎统一（编排层实现，引擎无感知）；换引擎重跑只替换该引擎意见组 |

## 10. 测试策略

| 层 | 用例 |
|---|---|
| kb-core `budget.spec.ts` | splitIntoBatches：同目录同批 / 单文件超预算独占+oversized / 达上限→uncovered 尾部（字典序前缀）/ 总量不超→单批 / 确定性（同输入同输出）/ 恰好装满边界；**不变式：Σ文件成本 ≤ budget ⇒ flattenDiff 全量无 TRUNCATION_MARK** |
| shared | AI_STATES 含 partial；AiBatchSummary 类型编译面 |
| worker `ai-review.processor.spec.ts` | 假引擎按批成败矩阵：全成→done+ai_batch / 部分败→partial+成功批落库+failed 记录 / 全败→unavailable 走 degrade（告警去重键不变）/ 不超阈值→单次路径（引擎只调 1 次、不写 ai_batch）/ partial 幂等早退 / force 重跑整组替换+批次重算 / uncovered 落摘要 / partial 不发 alert（notify 断言不调用） |
| api | ReviewDetailView 序列化 aiBatch（含 null 形态） |
| web | 标签字典 partial；详情提示条三分支文案（按既有视图测试模式，轻量） |
| 回归 | `pnpm -r build` + `pnpm test:unit` 全绿；r4161 量级真实大提交 dev 验证分批链路 + 页面提示（任务 7） |

## 11. 部署影响（重要）

1. **本 change 有 1 个迁移**（reviews.ai_batch）：服务器侧 `load 新镜像 → 重跑 migrate → up`。与 claude-headless-container 的「零新迁移勿重跑」**相反**，交付清单与 runbook 口径必须更新，防漏跑导致 worker 写 ai_batch 报列不存在。
2. 服务器 `.env` 追加 `KB_AI_REVIEW_MAX_BATCHES=4`（或省略走默认）；compose 白名单更新已含在 deploy bundle 重打范围。
3. `KB_AI_DIFF_BUDGET` 现值 4096 不需要改——语义升级后它就是单批阈值；调大它 = 每批装更多、批数更少。

## 12. 风险与取舍清单

- **收尾一次落库 vs 逐批流式**：选前者（重试语义干净 + 整组替换零特判），代价是进程崩溃丢已成功批（job 重跑补齐）。
- **每批独立检索（4×codegraph 调用）**：串行可接受；未做检索结果跨批复用（YAGNI，批间 path 集合不相交）。
- **迁移引入**：部署流程多一步 migrate，靠 §11.1 的文档+清单双保险。
- **partial 不告警**：取舍点——告警面向「需要管理员出手」的故障（引擎不可用）；部分批失败是可自愈的增强面降级，页面标注即可。若上线后想加告警，复用 degrade 的去重闸即可，不构成本期范围。
