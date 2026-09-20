# ai-qa-and-mcp subagent 进度检查点（协调状态，恢复用；不替代 plan/OpenSpec checkbox）

- review_mode: standard（仅风险任务派每任务 reviewer，1 轮 review-fix 封顶；全部完成后 1 次最终轻量审查，CRITICAL/IMPORTANT 最多 1 轮修复复查）
- tdd_mode: tdd（implementer/修复 agent 必须先加载 test-driven-development，回报 RED/GREEN 证据）
- build_mode: subagent-driven-development（subagent_dispatch: confirmed）
- 分支: feature/20260920/ai-qa-and-mcp（isolation=branch 已绑定）

## 当前 task

- plan task 唯一文本: Task 8: QA 纯函数（二）——引用锚点校验句级状态机 + SSE 事件构造 + 缓存键
- 映射 OpenSpec task: 无直接勾选点（底座）：2.2 引用锚点校验 + qa_cache 的组成部分，勾选点在 T9（编排消费）
- 阶段: dispatching
- 风险预判: 公共 API 契约命中（新纯函数导出供 T9 消费）+ diff 可能 >200 → 派 reviewer；纯函数无 IO/无并发/schema 面；引用校验状态机与 SSE 事件族须与 T1 的 @kb/shared 事件类型同源
- 勾选注意: T8 首步骤「写失败单测」经 T7 标题修正后已天然唯一，其余通用标题勾选前仍须先验唯一性
- 下游派发要点（T9 必读）: ①共享单例 Retrieval（池为实例字段）+ 决定 fullTextSearch projectId 形参收窄；②顺带补 T7 Ruling 5「## 检索命中」清单段正向断言
- 风险预判: 跨模块协调命中（kb-core source.ts 追加执行封装 + apps/api 新 qa 目录）+ 公共 API 契约命中（kb-core 新导出 extract-terms/assemble-context/codegraphNode 供 T9 消费）+ diff 可能 >200 → 派 reviewer；纯函数为主、无并发/schema 面；spawn 封装须与 codegraph-client 的 run 同构（60s SIGKILL、LC_ALL=C.UTF-8）
- 勾选注意: T7 首步骤「写失败单测」与 T8 重名（既定裁定）——勾选前必须先验唯一性，不唯一则最小修正计划标题后再 task-checkoff
- 风险预判: 安全敏感面轻度命中（token 明文一次性展示 UI 面，须钉「关闭后不可再见」语义）+ diff 可能 >200 → 派 reviewer；纯 apps/web 前端，无后端/schema/并发面；仓规禁止 .vue 组件测试，接线由源码断言 spec 钉住
- 勾选注意: 5 个复选框；Step 1「写失败测试」/Step 5「提交」等通用标题勾选前必须先验唯一性，不唯一则最小修正计划标题后再 task-checkoff
- 风险预判: 安全敏感面命中（PAT 生成/校验、明文唯一一次回显、无存在性泄漏、last_used_at 节流写）+ 公共 API 契约命中（新 REST 端点 /me/tokens）→ 必派 reviewer
- 勾选注意: 7 个复选框；首步骤标题含 pat.spec.ts 文件名预计唯一；Step 2「跑单测确认失败」/Step 7「提交」等通用标题勾选前必须先验唯一性，不唯一则最小修正计划标题后再 task-checkoff

## 已完成 task 摘要

- T1: complete（实现 e1313fd + 修复 7aa0afa；规格 ✅ / Approved，re-review 全部 ADDRESSED 无新破坏；全量 749/749；风险信号曾命中 diff>200 → 已完成一轮 review-fix；deferred minors：describe 组织、budgetFromEnv 端口注释——留最终审查 triage）
- T2: complete（实现 a16c1dd；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2：薄壳多余 re-export getProjectRowCore → 留最终审查 triage、RED 不可 git 复现 → 无需行动；实现者 3 条 Ruling 审查核实成立；全量 752/752 + int 274）
- T3: complete（实现 f5e5a85；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2：fullTextSearch projectId 形参未用（简报签名如此）→ T9/T12 消费后决定收窄、信号量池为 Retrieval 实例字段 → T9/T12 应共享单例（列入下游派发要点）；审查独立复跑 67/765/19 + 双 tsc + 控制字节全数复现，semaphore/fts blob 逐字节相等，剥离唯一化过度剥离双向分析通过，callees Ruling 与并发 D1（SearchService 单例、池未退化）核实成立；752→765 + 三个未改动 int spec 19 全绿；勾选裁定：首步骤标题与 T7/T8 重名 → 最小修正为「写失败单测（retrieval.spec + history-core.spec）」）
- T4: complete（实现 63527e5；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2 均不要求整改：down() 防御性 IF EXISTS、类级 @Index 与 DDL 同名约束并存系既有实体模式仅记录；9 项核实全过，reviewer 独立复跑 int 8/8 + unit 765 + tsc 0 + dev 库 \dt 18 表 + pg_constraint/pg_indexes 抽查；实现者 5 条 Ruling 5/5 核实成立；unit 基线 765 保持）
- T5: complete（实现 0448413；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 3 均不要求整改：报告非承重数字自报失实（承重数字全对，改报告习惯）、'Not Found' 英文消息沿用 hooks 防枚举先例、已吊销 DELETE→404 腿无显式 int 用例 → T11 派发要点顺带补；安全红线 8 项独立核实全过（含 Ruling 3 写侧存在性静默属实），3 条 Ruling 全成立；reviewer 复跑 int 7/7 + kb-core 67 + unit 773/76 + build 0 + 控制字节 10/10；unit 基线 765→773 / 76 files；task-checkoff 语义核实：纯校验器（comet-runtime.mjs:14079），要求文本全文件唯一且已勾选，零写入）
- T6: complete（实现 3c25e41；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 1 不要求整改：qa-wiring 源码断言文本级上限系简报明文规定的机制、与既有 notifications-wiring 同档 → T10 写 QaView 部分时如余力顺带收紧（如 await 形态）；明文一次性展示语义逐行核实成立（唯一持有点 created ref、@closed 置 null、零持久化、警示在 el-alert 标题）、Ruling 2 为实测有效的新加强断言；reviewer 复跑 web 103/103 + build 0 + unit 778/77 + 控制字节 6×0；api.ts 纯追加零删改；unit 基线 773→778 / 77 files）
- T7: complete（实现 dbcf970；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2 不要求整改：报告分文件统计与 numstat 不符（仅留档准确性，总数一致）、Ruling 5「## 检索命中」清单渲染无正向断言 → T9 顺带补；Produces 契约逐行相符、与 codegraph-client run 并排比对逐行同构、既有三导出零删改（-2 行确证 import/汇出扩名）、7 条 Ruling 全部成立；reviewer 复跑 qa+kb-core 88/88 + unit 799/79 + build 0 + 控制字节 7×0；unit 基线 778→799 / 79 files；勾选裁定：首步骤标题与 T8 重名 → 最小修正为「写失败单测（extract-terms.spec + assemble-context.spec + source.spec 追加）」）
