# TASK-031 customization-ledger

> 本页是历史归档的登记页；完整原文见 `../res/TASK-031/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-031 |
| 日期 | 2026-10-23 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-10-23-customization-ledger` |
| 证据 | `任务列表/res/TASK-031/` |

## 概要

产品的定制关联体系原方案（2026-10-14 定制台账与代码关联方案）规划的仓库侧扫描管线（tools/customizations/ + index.json）从未实施，平台侧只有静态演示页；团队实际需要的「这个定制改了哪些代码、谁确认、谁发布」无处落地。本 change 转向在平台里直接建**可写的定制台账**：条目手动创建/编辑/删除或 CSV 批量导入，代码关联不做自动检索而由人工维护 svn 修订号，点修订直接跳转对应 diff。

## 范围

- 新增平台可写资源「定制条目」：数据库两张新表（customizations + customization_revisions，迁移 1760000000016），条目唯一键为三元组（定制号 + 型号集合 + 定制日期），同号允许多行
- 新增 REST 面：`/admin/projects/:id/customizations` 七个端点（列表/新建/编辑/删除/CSV 行导入/修订关联增删），权限与停用 409 闸同 review-routes 口径，审计 kind `customization`
- CSV 批量导入（只新增跳过语义）：前端解析（UTF-8/GBK 自动识别、BOM 模板）成 rows JSON 提交，服务端逐行校验归一并返回四类逐行结果（新建/跳过/失败/警告），绝不 UPDATE 既有条目
- 代码关联人工维护：单条添加时校验修订已同步进 commits（未同步 400）；读取时 LEFT JOIN 展示作者/日期/消息，点按跳 `/diff/:productSlug/:projectSlug?rev=N` 复用既有 diff 链路
- web 新增台账页 `/projects/:id/customizations`（磁贴统计/筛选/表格+三条线详情卡）与创建/编辑、CSV 导入两个弹窗；项目详情右栏新增入口卡（所有可访问用户可见）
- 新增文档 `docs/kb-platform/customization-ledger.md`

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
