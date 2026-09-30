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
