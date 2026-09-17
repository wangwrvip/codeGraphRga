# codeGraphRga 产品线代码知识库

四条产品线（安防监控、路由器、工控机、单片机）SVN 代码的统一知识库底座：codegraph 每项目独立索引 + 后续 Web 平台（检索/评审/通知/AI 问答）。

## 目录结构

- `products/<产品>/<项目>/`：代码数据区（**只读**，只放 SVN 工作副本）。产品位与命名规范见 `products/README.md`：surveillance（已启用，首个项目 fgv100）、router / industrial-pc / mcu（预留）。目录名英文 kebab-case（`^[a-z0-9]+(-[a-z0-9]+)*$`）。
- `docs/`：知识库文档（导入记录 `docs/knowledge-base/fgv100-import-record.md`、验证报告 `docs/knowledge-base/fgv100-verification-report.md`）。
- `openspec/`：变更规格。
- 平台自身代码将放 `apps/`（后续 change 建立），不得混入 `products/`。

## 索引策略

- 根索引：仓库根 `codegraph.json` 以 `exclude: ["products/"]` 排除整个数据区，只覆盖知识库元结构与文档。根级排除一律改根 `codegraph.json`（本仓库非 git，不依赖 .gitignore），改后需 `codegraph index --force <仓库根>` 整棵重建。
- 项目索引：每个项目在自己目录内独立建 `.codegraph`（项目内 `codegraph.json` 控制 exclude/deprioritize，厂商 SDK 不入图）。
- 查询方式：CLI `codegraph <cmd> -p <项目目录>`（如 `codegraph explore -p products/surveillance/fgv100 "<符号>"`）；MCP 工具传 `projectPath`。根查询永远查不到产品代码，属预期。

## SVN 导入与同步维护

- 导入：`svn checkout --trust-server-cert-failures unknown-ca <SVN_URL> products/<产品>/<项目>`（服务器 https 自签证书、匿名只读；本机 svn 1.9.3）。
- 同步：项目目录内 `svn update --trust-server-cert-failures unknown-ca`；中断后重跑 checkout 同目录续传，锁定先 `svn cleanup`。
- 同步/重建项目索引：结构或 exclude 变更后 `codegraph index --force <项目目录>`；仅代码变更 `codegraph sync <项目目录>`。
- FGV100 实际数据（规模/语言分布/SDK 排除决策）见导入记录。

## 平台蓝图

后续 Web 平台（轮询监听、影响面通知、AI 初审等，共 5 个 change）的总体规划见 `.comet/batches/product-code-kb-platform.json`；本仓库当前为其第 1 个 change（底座）的产物。
