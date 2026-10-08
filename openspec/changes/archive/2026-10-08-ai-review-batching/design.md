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
