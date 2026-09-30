# ai-review-batching 验证报告（verify，full 模式）

- 日期：2026-09-30；分支 feature/20260929/web-ui-refresh（bound_branch 一致）
- 提交区间：30eea75（T1 派发 BASE）.. 48f88b6（微修复）；plan 头 base-ref 984ef53
- verify_mode=full（规模评估：7 任务 > 3、35 文件 > 8、delta spec 1 capability）

## 检查项结论（full 模式 7 项）

| # | 检查项 | 结论 |
|---|---|---|
| 1 | tasks.md 全部任务 `[x]` | PASS — 7/7（task-checkoff 逐条 PASS；plan 48/48 步同步全勾） |
| 2 | 实现符合 open 阶段 design.md 高层框架 | PASS — 分批决策/装箱/三态终局/落点 jsonb/web 提示/配置文档五节全落地 |
| 3 | 实现符合 Design Doc | PASS — §3 装箱算法五点（kb-core 9 用例钉住）、§4 编排（决策点插桩/切片跟随/收尾一次落库/终态表）、§5.1-5.3（AI_STATES 零迁移核实/ai_batch jsonb/detail 透传+列表不加）、§6 配置表、§7 文案、§9 边界表、§10 测试策略逐层落地、§11 部署口径（runbook 已改迁移必跑） |
| 4 | 能力规格场景全部通过 | PASS — 10/10，映射见下节 |
| 5 | proposal.md 目标满足 | PASS — 分批评审/partial/上限/页面提示/配置文档全部交付；非目标（引擎内部、argv 根治、实时进度、通知流转）零触碰 |
| 6 | delta spec 与 design doc 无矛盾 | PASS — build 期间无 Spec Patch；§4.4「markDone 单次路径写 NULL」与实现的分支化（单次路径不写该列）为终态等价的实现位移：旧行天然 NULL、重跑入口（48f88b6）清 NULL、单次路径不写列即保持 NULL，终值语义一致，不构成漂移 |
| 7 | Design Doc 可定位 | PASS — docs/superpowers/specs/2026-09-30-ai-review-batching-design.md（199 行，frontmatter 含 comet_change） |

## delta spec 10 场景 → 实现证据

| 场景 | 证据 |
|---|---|
| AI 无状态变更权 | writeComments 只写 review_comments；reviews.status 仅人工流转（实现+最终审查核实） |
| 引擎故障降级 | succeeded===0 → 既有 degrade 三段收口（T4 用例「全败→degrade」） |
| 部分批次失败 | partial + 成功批落库 + 「第 x/N 批失败」标注；dev 实证 r4161 3/4 批 18 条意见、r4164 1/4 批 |
| 部分完成后手动重跑 | 幂等闸 force 放行 + 整组替换 + 批次按本次重算；**上一轮 partial 标注不再保留**——微修复 48f88b6 重跑入口重置 `ai_batch=NULL` 补齐该场景（api 187 用例新增钉住） |
| 小提交零影响 | 单次路径代码与 SQL 与改动前逐字节一致（最终审查对照）；dev 实证 r4163 无分批字样、ai_batch NULL |
| 大提交分批全成功 | r4166 done（分批 2 批）5 条意见；dev PG 落库形状抽查 |
| 同目录文件同批 | 路径字典序贪心 + kb-core 同目录用例 |
| 单批阈值沿用 KB_AI_DIFF_BUDGET | budgetFromEnv 不动、语义升级；r4161 落库 threshold=4096 |
| 超大提交达上限 | 保留字典序前 N 批 + uncovered 明示不静默丢；r4161 uncovered=1856 dev 实证 |
| 上限可配置 | KB_AI_REVIEW_MAX_BATCHES positiveFromEnv 默认 4 + compose 白名单 + deploy.md 变量表 |

## 测试与构建证据（本验证会话新鲜执行）

- `pnpm -r build`：8 包全部构建成功（guard build --apply 内含重复执行亦全过）
- `pnpm test:unit`：115 文件 / 1193 用例全绿（含本 change 新增：kb-core 9、shared、worker 9、api rerunAi 1、web 三分支文案）
- `KB_IT=1 pnpm test:int`：17 failed / 434 passed / 2 skipped——失败集合与既有基线**逐文件完全一致零新增**（review-comments 1、review-files 3、migrate-commit-notify 3、projects-api 5、history-diff 4、migrate-ai-qa-mcp 1；干净树同红的历史漂移，非本 change 引入，退出码非零故未 record-check，如实记录）
- 重点 int：ai-review.int 29 例 / full-loop.int 13 例 / migrate.int 2 例全绿
- dev 实证（Task 7 + PG 独立抽查）：r4161 partial 4/3 批/uncovered 1856/threshold 4096/maxBatches 4 落库正确；r4166 done 2 批；r4163 小提交零影响；列表接口无 ai_batch（§5.3）、详情接口透传 aiBatch

## 代码审查（review_mode=standard）

- build 阶段最终轻量审查（opus，全 change diff 30eea75..d9098a1 + 全局亲跑）已完成：**2 MINOR、零 CRITICAL/IMPORTANT**；SQL 参数化、幂等闸、装箱边界、web 插值安全、配置回退、迁移 additive、文档口径全部通过
- MINOR#1（重跑入口 ai_batch 残留）已修复：48f88b6（+36/-5），TDD 红绿、api 187/web 239 全绿、diff 逐行复核
- 按去重条款，verify 阶段不重复评审 build 已审且未变化的 diff；build 后新增改动仅 48f88b6，已复核

## 接受偏差与遗留（含理由与影响范围）

1. **WARNING（接受偏差，Ruling #14）**：`oversized` 对全量 diff 计算（processor.ts:218）与 `uncovered` 存在交集——既超单批预算又落在上限外批次的文件同时进两个列表，提示条可能读成「对未评审文件声称截断评审」。接受理由：触发需「字典序排后 + 单文件超大 + 达批数上限」三条件叠加，极低频；纯展示层文案歧义，评论/状态/摘要数据本身正确；修复需改 splitIntoBatches 语义并重算已钉死的 9 个装箱用例期望，收益/风险比不划算。影响范围：仅 web 提示条一句话的可读性。后续 change 可让 oversized 只统计实际进批的文件。
2. **说明（非缺陷）**：既有 17 个 int 历史失败为干净树同红的漂移，本 change 未扩大（其中 migrate-commit-notify 的期望迁移数断言多收一个 ai_batch 名字，失败用例集合不变）。
3. **SUGGESTION（遗留清单，后续 change）**：`pnpm test:int <路径>` 位置参数与 filter 是 OR 关系实际跑全仓（Ruling #11③）；p12.ts:12,24 注释软化；SYNC_EVENT_KINDS 死常量。
4. **环境事项（非本 change）**：dev 机残留 worker 孤儿进程 PID 4165508 待人工清理；验证时段 dev LLM 引擎不稳属外部依赖。

## 最终评估

无 CRITICAL、无未接受 WARNING。7 项检查全 PASS、10/10 场景有实现与测试证据、构建与单测全绿、集成零新增失败、dev 大提交链路实证通过。**验证通过，可进入归档。**
