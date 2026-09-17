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
