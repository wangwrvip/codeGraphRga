## Why

定制类别目前是自由文本输入，实际业务只有三个固定值（简易定制 / 小定制 / 大定制），手输易出变体（同型号写法问题的翻版）；项目台账弹窗的型号仍是 allow-create 自由输入，与「设备型号由管理员登记」的体系脱节——台账侧应直接选用该项目已登记的型号。

## What Changes

- 两处表单（项目台账 CustomizationFormDialog + 录入页 EntryFormDialog/内联表单）的**类别改为固定下拉**：简易定制 / 小定制 / 大定制，可清空（类别本就可空后补）；常量收敛到 ledger-view-model 单一来源
- 项目台账弹窗的**型号改为下拉选择该项目已登记型号**（projects.models，来自 CustomizationLedgerView 已加载的 ProjectView）；保留 filterable + allow-create 作为存量未登记值（CSV 导入或旧数据）的兜底，编辑时不丢既有值
- 后端不动：category 仍宽松校验（≤64 字符，史前数据与 CSV 列不受影响）；型号归一/三元组唯一语义不变

## Capabilities

### Modified Capabilities
- `customization-ledger`: 台账页/录入页表单的类别输入形态与型号选项来源（UI 行为，验收场景微调）
- `customization-entry`: 录入页内联表单类别同样改固定下拉

## Impact

- affected: apps/web 三个文件（两弹窗 + 台账视图传参 + 常量）+ docs 口径；无 API/DB/迁移改动
- 兼容性：旧数据里非三值的类别在编辑时显示原值（el-select 值不在选项内仍显示），保存不强制改
