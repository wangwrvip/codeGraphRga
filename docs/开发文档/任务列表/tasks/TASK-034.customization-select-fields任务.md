# TASK-034 customization-select-fields

> 本页是历史归档的登记页；完整原文见 `../res/TASK-034/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-034 |
| 日期 | 2026-10-27 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-10-27-customization-select-fields` |
| 证据 | `任务列表/res/TASK-034/` |

## 概要

定制类别目前是自由文本输入，实际业务只有三个固定值（简易定制 / 小定制 / 大定制），手输易出变体（同型号写法问题的翻版）；项目台账弹窗的型号仍是 allow-create 自由输入，与「设备型号由管理员登记」的体系脱节——台账侧应直接选用该项目已登记的型号。

## 范围

- 两处表单（项目台账 CustomizationFormDialog + 录入页 EntryFormDialog/内联表单）的**类别改为固定下拉**：简易定制 / 小定制 / 大定制，可清空（类别本就可空后补）；常量收敛到 ledger-view-model 单一来源
- 项目台账弹窗的**型号改为下拉选择该项目已登记型号**（projects.models，来自 CustomizationLedgerView 已加载的 ProjectView）；保留 filterable + allow-create 作为存量未登记值（CSV 导入或旧数据）的兜底，编辑时不丢既有值
- 后端不动：category 仍宽松校验（≤64 字符，史前数据与 CSV 列不受影响）；型号归一/三元组唯一语义不变

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
