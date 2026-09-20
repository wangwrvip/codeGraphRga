# ai-qa-and-mcp subagent 进度检查点（协调状态，恢复用；不替代 plan/OpenSpec checkbox）

- review_mode: standard（仅风险任务派每任务 reviewer，1 轮 review-fix 封顶；全部完成后 1 次最终轻量审查，CRITICAL/IMPORTANT 最多 1 轮修复复查）
- tdd_mode: tdd（implementer/修复 agent 必须先加载 test-driven-development，回报 RED/GREEN 证据）
- build_mode: subagent-driven-development（subagent_dispatch: confirmed）
- 分支: feature/20260920/ai-qa-and-mcp（isolation=branch 已绑定）

## 当前 task

- plan task 唯一文本: Task 11: apps/mcp 骨架——HTTP 进程 + stateless 传输 + PAT 鉴权 + 限流 + healthz
- 映射 OpenSpec task: 3.1——计划 Step 6 勾选二选一（本任务勾 or 等 T12 一并勾），二选一后在 tasks.md 行尾注明
- 阶段: dispatching（T10 已收口 a9c120d + 复审 ADDRESSED；T11 简报生成后派发实现者）
- 风险预判: 公共 API 面（新 workspace 包 @kb/mcp + 根 package.json dev:mcp script + pnpm-lock 变更）+ 外网依赖安装（@modelcontextprotocol/sdk 1.30.0 精确锁，需代理）+ 新进程面（node:http 非 Nest）+ 授权面外溢（T5 MINOR-3 顺带补 int 用例）→ 派 reviewer
- 下游派发要点（T11 必读）: ①pnpm install 走 .npmrc 代理（192.168.50.32:7890，失败按 network-proxy 记忆排查）；SDK 精确锁 1.30.0 不上浮；②apps/mcp 是新 workspace 成员——先核实 pnpm-workspace.yaml 已含 apps/*；③SDK import 路径按 node_modules 实际 d.ts 写（.../server/streamableHttp.js 与 .../server/mcp.js），不凭记忆；④tasks.md 3.1 勾选二选一 + 行尾注明；⑤协调者授权追加：T5 审查 MINOR-3 顺带补 apps/api/test/tokens.int.spec.ts 已吊销 token DELETE→404 显式用例（pathspec 显式含该文件）；⑥Step 5 手工冒烟需 dev pg（pnpm dev:pg；KB_MCP_PORT=3110 + 两条 curl）；⑦task-checkoff 规范文本传整行含 `**`（T10 实证）
- 后续任务备忘（自本块起累积）: T14 冒烟前统一清 kb_test 的 dbg9 族残留（projects id=1700 + 挂接 qa_sessions/qa_messages/sync_events 各行，T9 审查 M1 实测）；T12 派发注意三池存档（MCP 独立进程第三池，极端 CLI 并发≈3+3+3；若终审需进程级统一属独立重构不得顺手做）；终审 triage 累积：T1 describe 组织 + budgetFromEnv 端口注释、T2 薄壳多余 re-export getProjectRowCore、T9 M2 非事务窗口、降级答案短路人轮回放取舍（T14/终审）、T10 M-3 流式中新建会话按钮无禁用（与流式互斥收口一并考虑）

## 已完成 task 摘要

- T1: complete（实现 e1313fd + 修复 7aa0afa；规格 ✅ / Approved，re-review 全部 ADDRESSED 无新破坏；全量 749/749；风险信号曾命中 diff>200 → 已完成一轮 review-fix；deferred minors：describe 组织、budgetFromEnv 端口注释——留最终审查 triage）
- T2: complete（实现 a16c1dd；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2：薄壳多余 re-export getProjectRowCore → 留最终审查 triage、RED 不可 git 复现 → 无需行动；实现者 3 条 Ruling 审查核实成立；全量 752/752 + int 274）
- T3: complete（实现 f5e5a85；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2：fullTextSearch projectId 形参未用（简报签名如此）→ T9/T12 消费后决定收窄、信号量池为 Retrieval 实例字段 → T9/T12 应共享单例（列入下游派发要点）；审查独立复跑 67/765/19 + 双 tsc + 控制字节全数复现，semaphore/fts blob 逐字节相等，剥离唯一化过度剥离双向分析通过，callees Ruling 与并发 D1（SearchService 单例、池未退化）核实成立；752→765 + 三个未改动 int spec 19 全绿；勾选裁定：首步骤标题与 T7/T8 重名 → 最小修正为「写失败单测（retrieval.spec + history-core.spec）」）
- T4: complete（实现 63527e5；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2 均不要求整改：down() 防御性 IF EXISTS、类级 @Index 与 DDL 同名约束并存系既有实体模式仅记录；9 项核实全过，reviewer 独立复跑 int 8/8 + unit 765 + tsc 0 + dev 库 \dt 18 表 + pg_constraint/pg_indexes 抽查；实现者 5 条 Ruling 5/5 核实成立；unit 基线 765 保持）
- T5: complete（实现 0448413；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 3 均不要求整改：报告非承重数字自报失实（承重数字全对，改报告习惯）、'Not Found' 英文消息沿用 hooks 防枚举先例、已吊销 DELETE→404 腿无显式 int 用例 → T11 派发要点顺带补；安全红线 8 项独立核实全过（含 Ruling 3 写侧存在性静默属实），3 条 Ruling 全成立；reviewer 复跑 int 7/7 + kb-core 67 + unit 773/76 + build 0 + 控制字节 10/10；unit 基线 765→773 / 76 files；task-checkoff 语义核实：纯校验器（comet-runtime.mjs:14079），要求文本全文件唯一且已勾选，零写入）
- T6: complete（实现 3c25e41；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 1 不要求整改：qa-wiring 源码断言文本级上限系简报明文规定的机制、与既有 notifications-wiring 同档 → T10 写 QaView 部分时如余力顺带收紧（如 await 形态）；明文一次性展示语义逐行核实成立（唯一持有点 created ref、@closed 置 null、零持久化、警示在 el-alert 标题）、Ruling 2 为实测有效的新加强断言；reviewer 复跑 web 103/103 + build 0 + unit 778/77 + 控制字节 6×0；api.ts 纯追加零删改；unit 基线 773→778 / 77 files）
- T7: complete（实现 dbcf970；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2 不要求整改：报告分文件统计与 numstat 不符（仅留档准确性，总数一致）、Ruling 5「## 检索命中」清单渲染无正向断言 → T9 顺带补；Produces 契约逐行相符、与 codegraph-client run 并排比对逐行同构、既有三导出零删改（-2 行确证 import/汇出扩名）、7 条 Ruling 全部成立；reviewer 复跑 qa+kb-core 88/88 + unit 799/79 + build 0 + 控制字节 7×0；unit 基线 778→799 / 79 files；勾选裁定：首步骤标题与 T8 重名 → 最小修正为「写失败单测（extract-terms.spec + assemble-context.spec + source.spec 追加）」）
- T8: complete（实现 f81949c；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 1 不要求整改：Ruling 2 防御分支（known 命中但 resolve 返 null → 整句剥离）无专属单测 → T9 顺带补；reviewer 以 --experimental-transform-types 独立行为探针超越既有测试（9 句边界字符逐一成句、3-delta 跨缓冲、sha256('[]') 独立复核）、5 Ruling 5/5 成立、cannot-verify 2/2 归属正确（生产 resolve/known → T9、SSE 传输层 → T9+T14）；门禁复跑 qa 5 files/28 tests + unit 82/812 + build 0 + 控制字节 6×0；unit 基线 799→812 / 82 files；T8 首步骤经 T7 修正后天然唯一，task-checkoff 直接 PASS）
- T9: complete（实现 adf24e3；审查 Approved——CRITICAL 0 / IMPORTANT 0 / MINOR 2 不要求整改：M1 kb_test dbg9 族残留且报告「无残留」自报失实（实测 projects id=1700+session 1+messages 2+sync_events 1）→ T14 冒烟前统一清库、M2 appendUser→beginAssistant 非事务窗口错答回放边角 → 终审 triage；R1 双池裁定无问题——四证据链（设计 §3=信号量工厂语义、T3-D4 既判、白名单内唯一合规形态、QA 面自有 4+1 护栏兜底），T12 后三池存档备查；R12 依赖追加（@kb/llm-client workspace:*）核实构建必需且与五先例同构；12 Ruling 全属实（含占位行方案、读取时点真 bug 修复、显式 200）；观察项：降级答案可经重复短路人轮回放（简报字面实现）→ T14/终审定夺；门禁亲跑 qa 6/32 + int 12/12 + unit 83/816 + build 0 + 控制字节 14×0 + 授权三处恰面内；tasks.md 2.1/2.2/2.3 已随实现勾选（本 change 首个 OpenSpec 勾选点）；unit 基线 812→816 / 83 files）
- T10: complete（实现 d64e55e + 修复轮 a9c120d；审查 Needs changes C0/I1/M2 → 复审 ADDRESSED 转 Approved——I-1 QaView 两处取尾 undefined 守卫 + el-select 流式禁用（首问建会话失败吞 toast / 流中切项目静默断流两路径），实现者 catch 正向合取形态（toast 置守卫外恒执行）经复审独立等价性验证；M-1 CRLF 注释改如实 + M-2 断言扩拦 function/const/let/var 顺带修；复审新留档 M-3 流式中新建会话按钮无禁用（修复前即存在）→ 终审 triage；7+2 Ruling 全核实；四门禁独立复跑 web 132/132 + unit 845/84 + 双 build exit 0；cannot-verify 3 项（浏览器流式渲染/真实 429 404 JSON/AbortController）→ T14；tasks.md 2.4 已随实现勾选；unit 基线 816→845 / 84 files, web 103→132）
