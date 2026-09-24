# 升级判定检查（build → verify 前，2026-09-24）

- 质变信号复核：无——纯 apps/web 前端薄视图层（模板拆分 + 空态组件 + 接线 spec），不涉 capability / public API / schema / 跨模块协调 / 深层架构。
- 文件数 tripwire：命中——7 个代码文件（ProjectListView / ProjectNotFound(新) / ProjectDetailView / HistoryView / BrowseView / CommitDiffView / project-entry-wiring.spec.ts）> 提示阈值 6。
- 用户拍板：**继续 tweak 轻量流程**（用户确认原因：全部为 apps/web 前端薄改动、无质变信号，构建/单测/HTTP 走查证据已齐）。
