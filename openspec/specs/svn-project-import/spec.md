# svn-project-import Specification

## Purpose
TBD - created by archiving change setup-product-kb-import-fgv100. Update Purpose after archive.
## Requirements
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

