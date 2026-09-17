# Comet Design Handoff

- Change: setup-product-kb-import-fgv100
- Phase: design
- Mode: compact
- Context hash: 566328f5eb85702a5f1a8d7dc15217d568cb1a50f703e5abef708ace0b425827

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/setup-product-kb-import-fgv100/proposal.md

- Source: openspec/changes/setup-product-kb-import-fgv100/proposal.md
- Lines: 1-29
- SHA256: 2ff1ad2e8466bad7246ecc951d6c281f8360305b74488012e501b208631e2916

```md
## Why

团队的四条产品线（安防监控、路由器、工控机、单片机）代码分散在各 SVN 仓库中，缺少统一的代码知识库：无法按产品检索符号与调用关系，新提交缺少影响面上下文。本 change 是整个"产品线代码知识库平台"（见 `.comet/batches/product-code-kb-platform.json`，共 5 个 change）的第一步——先搭底座并验证核心索引价值，再在其上构建 Web 平台。

## What Changes

- 建立 `products/<产品>/<项目>/` 两级目录规范（英文 kebab-case：surveillance、router、industrial-pc、mcu），作为知识库代码数据区
- 配置根级 `.codegraph` 索引排除产品代码（`codegraph.json` exclude），根索引只覆盖知识库元结构与文档
- 通过 `svn checkout` 导入首个项目：安防监控产品 FGV100 至 `products/surveillance/fgv100/`（保留工作副本，历史查询走 SVN 服务器）
- 为 FGV100 建立每项目独立的 codegraph 索引，实测验证 C/C++ 解析质量、符号/调用链检索与 impact 影响面查询
- 沉淀知识库 README：产品/项目层级、索引策略、维护方式与平台蓝图（供后续 change 引用）

## Capabilities

### New Capabilities
- `product-kb-structure`: 知识库目录规范与索引边界——产品/项目两级结构、命名规则、根索引与项目索引的职责划分（根索引排除产品代码，每项目独立索引）
- `svn-project-import`: SVN 项目导入与索引验证——svn checkout 工作副本、每项目 codegraph init/索引、C/C++ 解析与影响面查询质量验收

### Modified Capabilities

（无——本仓库此前无任何 spec）

## Impact

- 新增 `products/surveillance/fgv100/`（SVN 工作副本，体积待实测；SVN 仓库地址已由用户提供：`https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple`，内网直连，https 自签证书场景由导入任务处理）
- 修改根 `codegraph.json`（如尚无则新建）：exclude `products/`
- 新增知识库说明文档（README/CLAUDE.md 补充）
- 依赖：本机 `svn 1.9.3`（已确认可用）、`codegraph` CLI/npm 库（已安装）
- 磁盘预算：450G 可用，充足

```

## openspec/changes/setup-product-kb-import-fgv100/design.md

- Source: openspec/changes/setup-product-kb-import-fgv100/design.md
- Lines: 1-43
- SHA256: 7c0c924acdcb93f093cf1c8f39b1e85ee6fcc2cfb88a9fd904cb9762834fa5c5

```md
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

```

## openspec/changes/setup-product-kb-import-fgv100/tasks.md

- Source: openspec/changes/setup-product-kb-import-fgv100/tasks.md
- Lines: 1-24
- SHA256: 2c9146f4c6e6403d27342f90ef59f6b88e9ec018949d5a45a595fcd42e4682fc

```md
## 1. 目录规范与根索引边界

- [ ] 1.1 创建 `products/` 目录骨架（`surveillance/` 实建，`router/`、`industrial-pc/`、`mcu/` 按规范预留说明写入文档而非空目录）
- [ ] 1.2 配置根 `codegraph.json`：`exclude: ["products/"]`（文件不存在则新建），并在知识库文档中记录根索引职责边界
- [ ] 1.3 重建根索引并验证排除生效：根目录查询不返回 `products/` 下任何符号

## 2. FGV100 SVN 导入

- [ ] 2.1 【前置：用户提供 SVN 仓库地址与凭据】连通性验证 `svn info <url>`，失败则阻塞报告（含证书/凭据问题的处理说明）
- [ ] 2.2 `svn checkout` 导入至 `products/surveillance/fgv100/`，完成后 `svn info`、`svn log -l 10` 验证工作副本可用
- [ ] 2.3 实测记录代码规模/语言分布/目录结构（是否含厂商 SDK 大树），写入导入记录

## 3. 项目索引与质量验证

- [ ] 3.1 视 2.3 结论配置项目级 `codegraph.json`（exclude 厂商 SDK 大目录 / deprioritize 通用名目录），在 `products/surveillance/fgv100/` 内执行 `codegraph init` 建索引
- [ ] 3.2 验证符号/调用链检索：对核心模块代表性函数执行 `codegraph explore` / `callers`，确认返回源码与调用路径；记录 C/C++ 覆盖情况（含中文注释文件）
- [ ] 3.3 验证影响面查询：对已知被多处调用的函数执行 `codegraph impact`，确认影响半径可用；结论写入验证报告
- [ ] 3.4 若 3.2/3.3 发现解析质量问题，调整 exclude/deprioritize 后重建索引并复验，最终结论沉淀

## 4. 知识库文档与收尾

- [ ] 4.1 编写知识库说明文档（README）：产品/项目层级、命名规范、索引策略（根排除+每项目独立）、SVN 导入与同步维护方式、平台蓝图入口（引用 `.comet/batches/product-code-kb-platform.json`）
- [ ] 4.2 在 CLAUDE.md/AGENTS.md 增补知识库结构速览（产品数据区只读、查询用 projectPath）
- [ ] 4.3 汇总本 change 验证证据（索引统计、查询样例输出）供 verify 阶段使用

```

## openspec/changes/setup-product-kb-import-fgv100/specs/product-kb-structure/spec.md

- Source: openspec/changes/setup-product-kb-import-fgv100/specs/product-kb-structure/spec.md
- Lines: 1-30
- SHA256: 7cacdcc2d276e9229e24f65c6707f53d51d3f22ba287b3da508c3807890771e6

```md
## ADDED Requirements

### Requirement: 产品/项目两级目录结构
知识库 SHALL 在仓库根下维护 `products/<产品>/<项目>/` 两级目录：产品目录使用英文 kebab-case 命名，首批预留 `surveillance`（安防监控）、`router`（路由器）、`industrial-pc`（工控机）、`mcu`（单片机）四个产品位；项目目录同样使用英文 kebab-case，直接承载该项目的代码工作副本。

#### Scenario: 查看知识库目录结构
- **WHEN** 查看 `products/` 目录
- **THEN** 存在 `surveillance/` 子目录，且 `surveillance/` 下存在本项目导入的 `fgv100/` 项目目录

#### Scenario: 命名规范校验
- **WHEN** 新增产品或项目目录
- **THEN** 目录名 MUST 匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`（英文 kebab-case），不得使用中文或大写字母

### Requirement: 根索引与项目索引的职责边界
根级 `.codegraph` 索引 SHALL 通过 `codegraph.json` 的 `exclude` 配置排除整个 `products/` 数据区，仅覆盖知识库元结构与文档；每个导入的项目 MUST 在其项目目录内建立独立的 `.codegraph` 索引，索引之间互不污染。

#### Scenario: 根索引不吞产品代码
- **WHEN** 在仓库根运行 `codegraph explore` 或等价查询
- **THEN** 结果不包含 `products/` 下任何项目代码的符号

#### Scenario: 项目索引可独立查询
- **WHEN** 以 `products/surveillance/fgv100` 为 projectPath 查询
- **THEN** 返回该项目自身的符号、源码与调用关系，且不包含其他项目或其他仓库元结构的内容

### Requirement: 知识库说明文档
仓库根 SHALL 提供知识库说明文档（README 或等价文档），说明产品/项目层级约定、索引策略（根索引排除、每项目独立索引）、SVN 导入与同步维护方式，并概述后续平台蓝图（引用 `.comet/batches/product-code-kb-platform.json`）。

#### Scenario: 新成员理解知识库布局
- **WHEN** 阅读知识库说明文档
- **THEN** 能获知目录规范、如何定位某产品的某项目代码、如何重建项目索引、以及平台整体规划入口

```

## openspec/changes/setup-product-kb-import-fgv100/specs/svn-project-import/spec.md

- Source: openspec/changes/setup-product-kb-import-fgv100/specs/svn-project-import/spec.md
- Lines: 1-41
- SHA256: ae7f7055af6d8484544e9b92cde0980966fb70cc10f2477bbcbcd07aa96b40bd

```md
## ADDED Requirements

### Requirement: SVN 工作副本导入
系统 SHALL 通过 `svn checkout` 将 FGV100 代码导入 `products/surveillance/fgv100/`，保留 `.svn` 工作副本元数据，使 `svn info` 与 `svn log` 可直接在本地目录执行（历史查询经由 SVN 服务器）。

#### Scenario: 导入后工作副本可用
- **WHEN** 导入完成后在 `products/surveillance/fgv100/` 运行 `svn info`
- **THEN** 命令成功返回仓库 URL、当前 revision 等信息

#### Scenario: 查询提交历史
- **WHEN** 运行 `svn log -l 10`
- **THEN** 返回最近提交记录（作者/时间/说明），证明历史可经服务器查询

### Requirement: 项目级 CodeGraph 索引
导入完成后系统 SHALL 在项目目录内执行 codegraph 初始化（`codegraph init` 或 npm 库 `CodeGraph.init`），建立每项目索引；若项目含厂商 SDK 等大目录，SHALL 通过项目内 `codegraph.json` 的 `exclude`/`deprioritize` 配置控制索引范围与排名。

#### Scenario: 索引建成
- **WHEN** 索引完成
- **THEN** `products/surveillance/fgv100/.codegraph/` 存在且 `codegraph status`（在该目录下）报告非零符号数

#### Scenario: 厂商 SDK 不拖累索引
- **WHEN** 项目内存在第三方 SDK 大目录且已在项目 `codegraph.json` 中 exclude
- **THEN** 该目录内容不进入索引，索引体积与建索引时长保持在预算内

### Requirement: 索引质量验证
本 change MUST 对 FGV100 实际代码完成索引质量验证并记录结论：符号/调用链检索（`explore`/`query`/`callers`）与影响面查询（`impact`）在 C/C++ 代码上的有效性；验证记录沉淀到知识库文档。

#### Scenario: 符号与调用链可查
- **WHEN** 对 FGV100 已知核心模块发起 `codegraph explore "<模块或函数名>"` 查询
- **THEN** 返回相关符号的源码与它们之间的调用路径

#### Scenario: 影响面可查
- **WHEN** 对已知被多处调用的函数执行 `codegraph impact <symbol>`
- **THEN** 返回其调用者及影响半径，作为后续平台"影响面通知"能力的数据可行性证明

### Requirement: 导入前置输入
执行导入前 MUST 具备有效的 SVN 仓库地址（及必要的访问凭据）；地址未提供时导入任务 SHALL 阻塞等待，不得以猜测地址执行。

#### Scenario: 缺少 SVN 地址
- **WHEN** 未提供 SVN 仓库地址即尝试执行导入任务
- **THEN** 任务失败并明确报告"缺少 SVN 仓库地址"，不产生任何部分导入产物

```
