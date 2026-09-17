## Context

本仓库（codeGraphRga）已安装 colbymchenry/codegraph（根级 `.codegraph` SQLite 索引 + MCP 守护），无业务代码，非 git 仓库。本 change 是"产品线代码知识库平台"5 个 change 的第 1 个（底座），平台级架构决策（NestJS + BullMQ + Vue3 + PG + Redis、轮询监听、通知、AI 初审引擎等）已在 brainstorming 阶段定案并记录于 `.comet/batches/product-code-kb-platform.json`，此处只做底座落地所需的技术决策。

环境约束：本机 `svn 1.9.3` 可用、`git svn` 不可用（已排除）、磁盘 450G 可用、外网操作走代理 `192.168.50.32:7890`。深度技术设计（Design Doc）在 design 阶段产出，本文档只覆盖 OpenSpec 要求的高层决策。

## Goals / Non-Goals

**Goals:**
- 确定 products/ 目录规范与索引边界的具体配置方式
- 确定 FGV100 的 svn 导入与索引流程及验收方法
- 确定根索引排除产品代码的落地手段

**Non-Goals:**
- Web 平台、通知、评审、AI 问答、MCP（后续 change）
- SVN 历史镜像（svnsync）或 git-svn
- 其他产品线代码导入

## Decisions

1. **导入方式：`svn checkout`（非 export / 非 svnsync）**。用户需要 `svn log/diff` 查每次提交内容且接受历史查询走服务器；export 无历史，svnsync 体积大且非必需。checkout 保留 `.svn` 元数据，后续平台 change 在此基础上做 `svn update` 定时同步。
2. **索引边界：根 `codegraph.json` 加 `"exclude": ["products/"]`**。codegraph 原生支持 gitignore 风格 exclude，且明确支持 SVN 场景（`include` 可拉回被 gitignore 的源码）。根索引职责收窄为知识库元结构；产品代码只在项目目录内建独立索引——这与平台"每项目独立索引、互不污染"的既定决策一致。
3. **索引建立：项目目录内 `codegraph init`**。CLI 与 npm 库（Node 22.5+ `node:sqlite`）均可；底座阶段用 CLI（简单直接、可重复执行），平台阶段由 worker 换用 npm 库嵌入，两者产出同构的 `.codegraph`。
4. **厂商 SDK 处理：实测后配项目级 `codegraph.json`**。导入完成后按实际目录结构决定 exclude（完全排除）或 deprioritize（保留可查但不抢占排名）；FGV100 具体结构导入时才可见，故作为任务内决策点而非预先硬编码。
5. **验证方式：已知符号的 explore/impact 实测**。选 FGV100 核心模块的代表性函数，验证调用链与影响半径，结论写入知识库文档，作为 change 4 影响面通知的数据可行性依据。
6. **非 git 仓库下的 gitignore 兼容**：本仓库无 `.gitignore`，codegraph 在非 git 项目会直接读取 `.gitignore` 文件（若存在）；为避免歧义，根级排除一律走 `codegraph.json`，不依赖 gitignore 语义。

## Risks / Trade-offs

- [SVN 服务器不可达或凭据复杂（https 证书/域账号）] → 导入任务前置连通性检查（`svn info <url>`），失败即阻塞报告，不产生半成品；必要时经 `--username/--password` 与 `--trust-server-cert` 参数处理。
- [FGV100 含超大厂商 SDK 导致索引耗时/体积超预算] → 决策 4 的项目级 exclude/deprioritize；`codegraph status` 监控索引规模，超阈值先排除再重建。
- [行尾/编码（GBK 注释等）导致解析丢符号] → 验证任务覆盖中文注释文件的符号抽取；异常时记录到验证报告，必要时对特定目录 deprioritize。
- [products/ 下将来出现平台代码与数据混杂] → 目录规范明确 products/ 只放代码工作副本，平台自身代码在 apps/（change 2 建立），文档在 docs/。
- [非 git 仓库无版本控制保护] → 本 change 只新增目录与配置文件，删除性风险低；`.codegraph` 索引可随时 `codegraph uninit` 重建。

## Migration Plan

1. 创建 `products/surveillance/` 与文档骨架；根 `codegraph.json` 配置 exclude（如文件不存在则新建）
2. 验证根索引排除生效（`codegraph index` 后确认 products/ 未入图）
3. 用户提供 SVN 地址后执行 `svn checkout` 导入 fgv100
4. 项目内 `codegraph init` 建索引（视结构配 exclude/deprioritize）
5. 执行质量验证（explore/callers/impact），结论写入知识库 README
6. 回滚：删除 `products/surveillance/fgv100/` 与其 `.codegraph`、还原 `codegraph.json` 即可，无持久副作用
