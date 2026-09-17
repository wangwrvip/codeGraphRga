# product-kb-structure Specification

## Purpose
TBD - created by archiving change setup-product-kb-import-fgv100. Update Purpose after archive.
## Requirements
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

