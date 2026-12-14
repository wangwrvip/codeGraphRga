# TASK-001 setup-product-kb-import-fgv100

> 本页是历史归档的登记页；完整原文见 `../res/TASK-001/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-001 |
| 日期 | 2026-09-17 |
| 状态 | 已完成（已归档） |
| 模块 | worker/db |
| 来源 | `openspec/changes/archive/2026-09-17-setup-product-kb-import-fgv100` |
| 证据 | `任务列表/res/TASK-001/` |

## 概要

团队的四条产品线（安防监控、路由器、工控机、单片机）代码分散在各 SVN 仓库中，缺少统一的代码知识库：无法按产品检索符号与调用关系，新提交缺少影响面上下文。本 change 是整个"产品线代码知识库平台"（见 `.comet/batches/product-code-kb-platform.json`，共 5 个 change）的第一步——先搭底座并验证核心索引价值，再在其上构建 Web 平台。

## 范围

- 建立 `products/<产品>/<项目>/` 两级目录规范（英文 kebab-case：surveillance、router、industrial-pc、mcu），作为知识库代码数据区
- 配置根级 `.codegraph` 索引排除产品代码（`codegraph.json` exclude），根索引只覆盖知识库元结构与文档
- 通过 `svn checkout` 导入首个项目：安防监控产品 FGV100 至 `products/surveillance/fgv100/`（保留工作副本，历史查询走 SVN 服务器）
- 为 FGV100 建立每项目独立的 codegraph 索引，实测验证 C/C++ 解析质量、符号/调用链检索与 impact 影响面查询
- 沉淀知识库 README：产品/项目层级、索引策略、维护方式与平台蓝图（供后续 change 引用）

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
