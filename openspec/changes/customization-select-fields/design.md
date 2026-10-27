# 设计（精简）

- **类别常量**：`ledger-view-model.ts` 导出 `CATEGORY_OPTIONS = ['简易定制','小定制','大定制']`；两处表单 el-select clearable，选项来自该常量（单一来源，录入页 import）
- **台账型号下拉**：`CustomizationLedgerView` 已持有 `ProjectView`（含 models，entry change 已回显）→ 作 prop 传入 `CustomizationFormDialog`，multiple select 的 el-option 换成登记型号列表；保留 filterable + allow-create（存量值兜底与防御），编辑预填值不在选项内时 el-select 原样显示
- **后端零改动**：category ≤64 宽松校验保持（CSV 类别列与史前数据不受影响）；型号归一/三元组语义不变，allow-create 走既有归一
