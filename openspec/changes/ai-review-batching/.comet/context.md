# Comet Design Handoff

- Change: ai-review-batching
- Phase: design
- Mode: compact
- Context hash: ea4d7134aa11fd629cbf10b264720bcbf9022af4da45d06d7b57d99fd9930665

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/ai-review-batching/proposal.md

- Source: openspec/changes/ai-review-batching/proposal.md
- Lines: 1-31
- SHA256: 936a97184021bb538d9dde466233095e3818684ace39b2d172b315dc3358901a

```md
# ai-review-batching

## Why

AI 初审对单次引擎调用的 prompt 有预算上限（`KB_AI_DIFF_BUDGET`=4096 字符，装不下即弃后续全部；影响面超 8192 时调用方列被清零），**大提交的 AI 意见覆盖面极低**：实测 r4155 影响面 296K 字符被裁到只剩符号清单、r4161 单笔 2059 文件 / 17.5MB diff；`llm-rag` 在大提交上还有约 1/9 概率因 reasoning 吃满输出预算而 `unavailable`。提交一个新文件夹（导入模块/生成代码）的场景已真实出现，预算截断让 AI 初审在这类提交上名存实亡。用户已确认方向：**定好一次评审的最大量，超过就分多次评审**；小提交不受影响，大提交在评审页做提示。

## What Changes

- **编排层分批评审**（`apps/worker/src/ai/ai-review.processor.ts`）：摊平 diff 总量超过单批阈值时，按文件路径排序贪心装箱拆成多批（同目录文件同批，保住头文件+实现文件的跨文件推理），逐批调用引擎并合并意见落库；不超过阈值走现状单次路径，**小提交零影响**。引擎接口 `review()` 不变，两引擎（`llm-rag` / `claude-headless`）统一分批。
- **`ai_state` 扩展 `'partial'`**：部分批次失败时，成功批的意见照常落库并标注「部分完成（第 x/N 批失败）」——与「没看成」(unavailable)、「看过了没问题」(done) 明确区分；全部批次失败维持现状 `unavailable`。
- **批数上限**（默认 4，`.env` 可配）：超出上限的文件标「未覆盖」，防止超大提交（如整目录导入）把调用次数、时长（claude-headless 每批约 165s）与 token 成本打爆。
- **评审页提示**：分批评审的评审在页面明示「改动较大，AI 分 N 批评审」及未覆盖文件信息，评审人一眼知道 AI 意见的覆盖范围。
- **配置面**：批数上限进 `.env` + compose 白名单；单批阈值与现有 `KB_AI_DIFF_BUDGET` 的关系（语义升级为单批上限 vs 新增独立变量）在 design 阶段定。
- **文档口径**：`ai-engine-setup.md`（预算章节从「截断」改「分批」、§7 已知限制更新）、`deploy.md` 变量表、`review-workflow-guide.md`（页面提示口径）。

### 非目标

- 不改引擎内部实现（`review()` 接口、prompt 模板、JSON 抠取）
- 不改 argv 传参方式（claude-headless 的 E2BIG 由分批后单批预算内自然规避，不做 prompt 走文件/stream 的根治）
- 不做评审进行中的实时批次进度推送（页面展示终态信息）
- 不改通知、评审流转、人工评审路径

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ai-reviewer`: 初审从「单次调用+预算截断」升级为「超阈值分批多次调用+合并」；`ai_state` 新增 `partial` 部分完成语义；新增批数上限与未覆盖标注；两引擎统一适用。

```

## openspec/changes/ai-review-batching/design.md

- Source: openspec/changes/ai-review-batching/design.md
- Lines: 1-42
- SHA256: f397085bbc4124b571c95d656d21d0464bd6f3ec10c817734ef9a95c447c3ce7

```md
# 实现说明（高层框架）

> 深度技术设计（批次元数据落点选型、阈值默认值与变量名、装箱算法细节、测试策略）在 design 阶段的 Design Doc 细化；本文只定框架与方向。

## 1. 分批决策与装箱

```
初审触发 → 取 review_files（已是结构化 DiffFile[]）
        │
   flattenDiff 总量 ≤ 单批阈值？
   ├── 是 ──▶ 现状单次路径（零改动）
   └── 否 ──▶ 按 path 排序贪心装箱 → 批列表（≤ 批数上限）
              │  超上限的尾部文件 → 「未覆盖」集合
              ▼
      for 批 in 批列表：
        引擎.review({ diff: 本批文件, impact: 按文件切片, context: 按 path 过滤 })
      合并 findings 落库
```

- **装箱**：文件按路径字典序排序后贪心装（同目录天然相邻同批）；单批内沿用 `flattenDiff` 现有截断语义兜底（单文件超预算仍会截，标注不丢）。
- **切片跟随**：`CommitImpact.files` 与 `ContextSnippet.path` 本就按文件组织，跟批过滤即可；每批内仍受 `KB_AI_IMPACT_BUDGET` / `KB_AI_CONTEXT_BUDGET` 约束。
- **单批阈值口径**（design 定案）：倾向候选 A——`KB_AI_DIFF_BUDGET` 语义从「截断上限」升级为「单批上限」（复用现有变量，运维已认知；截断弃尾行为被分批取代）；候选 B——新增独立 `KB_AI_BATCH_DIFF_BUDGET`。批数上限为新变量（默认 4）。

## 2. 状态与失败语义

- `AI_STATES` 扩展 `'partial'`（`packages/shared/src/constants.ts`）：TS 常量级扩展，**预期无 DB 迁移**（`reviews.ai_state` 为 varchar 存储值；design 阶段核实 entity 与既有值分布）。
- 三态终局：全部批成功 = `done`；部分失败 = `partial`（成功批意见照常落 `review_comments`，失败批次信息记录可见）；全部失败 = `unavailable`（现状）。
- 每批失败沿用引擎现有重试（llm-rag 适配层 / claude-headless 两次重试），编排层不额外重试整批。

## 3. 批次元数据与回传

评审页需要展示：分了几批、覆盖/未覆盖文件。落点候选（design 定案）：A. `reviews` 新增 jsonb 列（批次摘要）；B. 合成一条 `review_comments` 信息行。api 视图与 DTO 增加对应字段。

## 4. web 提示

- 列表页：`aiStateLabel` 增加 `partial` 标签（现有 `AI_STATE_LABELS` 已是字典渲染，扩展一行）。
- 详情页：AI 区顶部提示条「本提交改动较大，AI 分 N 批评审（M 个文件未覆盖）」。

## 5. 配置面与文档

- 新变量：批数上限（`.env` + compose appenv 白名单 + `deploy.md` 变量表——白名单不追加容器收不到，既有教训）。
- `ai-engine-setup.md` §三（预算语义）、§7（大提交限制章节改写：截断→分批，E2BIG 表述同步）、`review-workflow-guide.md` §七（AI 意见怎么读：partial 与未覆盖）。

```

## openspec/changes/ai-review-batching/tasks.md

- Source: openspec/changes/ai-review-batching/tasks.md
- Lines: 1-9
- SHA256: 8cdd14f333c8a8454f42cb10f41cf62257140c1f9009c2565838b86c251b10b3

```md
# 任务

- [ ] 1. `packages/shared` 词汇表与纯函数：`AI_STATES` 扩展 `'partial'`；分组装箱纯函数（路径排序贪心、单批预算、批数上限、未覆盖集合）+ 单测（含同目录同批、单文件超预算截断标注、达上限、不超阈值单批）
- [ ] 2. worker 编排层分批：`ai-review.processor.ts` 超阈值走分批循环（影响面/检索按文件切片跟随）、合并 findings 落库、部分失败 `partial` 语义（成功批照常落库+失败批次标注）、全部失败维持 `unavailable` + 既有告警/审计口径适配 + 单测
- [ ] 3. 批次元数据落库与 api 回传：落点选型实施（reviews jsonb 列或合成信息行，design 阶段定）、api 视图/DTO 增加批次摘要字段（批数、成功/失败、未覆盖文件）
- [ ] 4. web 评审页提示：列表 `AI_STATE_LABELS` 加 `partial` 标签；详情页 AI 区提示条「分 N 批评审/未覆盖 X 文件」
- [ ] 5. 配置面：批数上限 `.env` 变量（含默认值与非法回退）+ compose appenv 白名单追加 + `deploy.md` 变量表登记；单批阈值口径按 design 定案落地（复用 `KB_AI_DIFF_BUDGET` 语义升级或新变量）
- [ ] 6. 文档口径：`ai-engine-setup.md` §三预算语义与 §7 大提交限制改写（截断→分批、E2BIG 表述同步）、`review-workflow-guide.md` §七 partial/未覆盖口径
- [ ] 7. 回归验证：`pnpm -r build` + `pnpm test:unit` 全绿；用真实大提交（r4161 量级）在 dev 验证分批链路与页面提示

```

## openspec/changes/ai-review-batching/specs/ai-reviewer/spec.md

- Source: openspec/changes/ai-review-batching/specs/ai-reviewer/spec.md
- Lines: 1-52
- SHA256: b3bee42bd3779a9ae983cd3d29a65f47d833172436028e8e5fb95443c830ad6f

```md
## MODIFIED Requirements

### Requirement: AI 意见的边界
AI 初审意见 SHALL 以预填评论形式呈现并显著标注"AI 生成（引擎名）"；AI SHALL NOT 变更评审状态（approve/reject 仅限人工）；初审终态 SHALL 三态区分：全部成功为 `done`、分批下部分批次失败为 `partial`（成功批次意见照常落库并标注部分完成）、不可用为 `unavailable`；`unavailable` 不阻塞评审流程，`partial` 同样不阻塞。

#### Scenario: AI 无状态变更权
- **WHEN** AI 初审完成（含分批评审）
- **THEN** 评审状态保持 pending，等待人工终审

#### Scenario: 引擎故障降级
- **WHEN** LLM 服务或 claude CLI 不可用（全部批次失败）
- **THEN** 评审正常创建与流转，页面标注"AI 初审不可用"，管理员收到告警

#### Scenario: 部分批次失败
- **WHEN** 分批评审中第 x/N 批失败、其余批次成功
- **THEN** 成功批次的意见照常落库展示，`ai_state='partial'` 并标注「部分完成（第 x/N 批失败）」，评审流转不受影响

#### Scenario: 部分完成后手动重跑
- **WHEN** `ai_state='partial'` 的评审被手动重跑（force 或指定引擎）
- **THEN** 该引擎旧意见整组替换，批次与 `ai_state` 按本次重跑重新计算（不再保留上一轮 partial 标注）

## ADDED Requirements

### Requirement: 大提交分批评审
当摊平 diff 总量超过单批阈值时，系统 SHALL 按文件路径排序贪心装箱将变更文件拆分为多个批次，逐批调用 AI 引擎并合并意见；未超过阈值时 SHALL 保持现有单次调用路径不变。分批逻辑 SHALL 对两引擎（`llm-rag` / `claude-headless`）统一生效，引擎接口不变。

#### Scenario: 小提交零影响
- **WHEN** diff 总量不超过单批阈值
- **THEN** 走现状单次调用路径，行为与分批能力引入前完全一致

#### Scenario: 大提交分批全成功
- **WHEN** diff 总量超过单批阈值且所有批次初审成功
- **THEN** 各批次意见合并落库（`ai_state='done'`），评审页提示「改动较大，AI 分 N 批评审」

#### Scenario: 同目录文件同批
- **WHEN** 装箱拆批时同一目录下的多个文件
- **THEN** 它们尽可能落在同一批次（路径排序贪心装箱），保持头文件与实现文件的跨文件推理上下文

#### Scenario: 单批阈值沿用现有预算变量
- **WHEN** 运维调整 `KB_AI_DIFF_BUDGET`（原「diff 截断上限」）并重启 worker
- **THEN** 该值作为单批阈值生效：不超过它的提交行为不变，超过它的提交按新值分批；两引擎口径一致

### Requirement: 批数上限与未覆盖标注
分批评审 SHALL 设批数上限（环境变量可配，默认 4）；超过上限的文件 SHALL 标记「未覆盖」并在评审页明示，SHALL NOT 静默丢弃。

#### Scenario: 超大提交达上限
- **WHEN** 单笔提交（如整目录导入）装箱后批数超过上限
- **THEN** 仅评审前 N 批，超出文件在评审页标注「未覆盖 X 个文件」，调用次数与时长被上限兜住

#### Scenario: 上限可配置
- **WHEN** 运维在 `.env` 调整批数上限并重启 worker
- **THEN** 分批评审按新上限执行；未配置时回退默认值 4

```
