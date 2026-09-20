# ai-qa-and-mcp subagent 进度检查点（协调状态，恢复用；不替代 plan/OpenSpec checkbox）

- review_mode: standard（仅风险任务派每任务 reviewer，1 轮 review-fix 封顶；全部完成后 1 次最终轻量审查，CRITICAL/IMPORTANT 最多 1 轮修复复查）
- tdd_mode: tdd（implementer/修复 agent 必须先加载 test-driven-development，回报 RED/GREEN 证据）
- build_mode: subagent-driven-development（subagent_dispatch: confirmed）
- 分支: feature/20260920/ai-qa-and-mcp（isolation=branch 已绑定）

## 当前 task

- plan task 唯一文本: Task 5: kb-core pat.ts + projects-meta.ts + api /me/tokens 自服务端点
- 映射 OpenSpec task: 无本任务勾选点（底座）：kb-core pat.ts → 3.1（T11 PAT 鉴权中间件消费）；projects-meta.ts → 3.2（kb_projects 工具消费）；/me/tokens 端点支撑 4.3 的 token 管理说明
- 阶段: dispatching
- 风险预判: 安全敏感面命中（PAT 生成/校验、明文唯一一次回显、无存在性泄漏、last_used_at 节流写）+ 公共 API 契约命中（新 REST 端点 /me/tokens）→ 必派 reviewer
- 勾选注意: 7 个复选框；首步骤标题含 pat.spec.ts 文件名预计唯一；Step 2「跑单测确认失败」/Step 7「提交」等通用标题勾选前必须先验唯一性，不唯一则最小修正计划标题后再 task-checkoff

## 已完成 task 摘要

- T1: complete（实现 e1313fd + 修复 7aa0afa；规格 ✅ / Approved，re-review 全部 ADDRESSED 无新破坏；全量 749/749；风险信号曾命中 diff>200 → 已完成一轮 review-fix；deferred minors：describe 组织、budgetFromEnv 端口注释——留最终审查 triage）
- T2: complete（实现 a16c1dd；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2：薄壳多余 re-export getProjectRowCore → 留最终审查 triage、RED 不可 git 复现 → 无需行动；实现者 3 条 Ruling 审查核实成立；全量 752/752 + int 274）
- T3: complete（实现 f5e5a85；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2：fullTextSearch projectId 形参未用（简报签名如此）→ T9/T12 消费后决定收窄、信号量池为 Retrieval 实例字段 → T9/T12 应共享单例（列入下游派发要点）；审查独立复跑 67/765/19 + 双 tsc + 控制字节全数复现，semaphore/fts blob 逐字节相等，剥离唯一化过度剥离双向分析通过，callees Ruling 与并发 D1（SearchService 单例、池未退化）核实成立；752→765 + 三个未改动 int spec 19 全绿；勾选裁定：首步骤标题与 T7/T8 重名 → 最小修正为「写失败单测（retrieval.spec + history-core.spec）」）
- T4: complete（实现 63527e5；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2 均不要求整改：down() 防御性 IF EXISTS、类级 @Index 与 DDL 同名约束并存系既有实体模式仅记录；9 项核实全过，reviewer 独立复跑 int 8/8 + unit 765 + tsc 0 + dev 库 \dt 18 表 + pg_constraint/pg_indexes 抽查；实现者 5 条 Ruling 5/5 核实成立；unit 基线 765 保持）
