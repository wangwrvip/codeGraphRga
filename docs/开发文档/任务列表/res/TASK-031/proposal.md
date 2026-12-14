## Why

产品的定制关联体系原方案（2026-10-14 定制台账与代码关联方案）规划的仓库侧扫描管线（tools/customizations/ + index.json）从未实施，平台侧只有静态演示页；团队实际需要的「这个定制改了哪些代码、谁确认、谁发布」无处落地。本 change 转向在平台里直接建**可写的定制台账**：条目手动创建/编辑/删除或 CSV 批量导入，代码关联不做自动检索而由人工维护 svn 修订号，点修订直接跳转对应 diff。

## What Changes

- 新增平台可写资源「定制条目」：数据库两张新表（customizations + customization_revisions，迁移 1760000000016），条目唯一键为三元组（定制号 + 型号集合 + 定制日期），同号允许多行
- 新增 REST 面：`/admin/projects/:id/customizations` 七个端点（列表/新建/编辑/删除/CSV 行导入/修订关联增删），权限与停用 409 闸同 review-routes 口径，审计 kind `customization`
- CSV 批量导入（只新增跳过语义）：前端解析（UTF-8/GBK 自动识别、BOM 模板）成 rows JSON 提交，服务端逐行校验归一并返回四类逐行结果（新建/跳过/失败/警告），绝不 UPDATE 既有条目
- 代码关联人工维护：单条添加时校验修订已同步进 commits（未同步 400）；读取时 LEFT JOIN 展示作者/日期/消息，点按跳 `/diff/:productSlug/:projectSlug?rev=N` 复用既有 diff 链路
- web 新增台账页 `/projects/:id/customizations`（磁贴统计/筛选/表格+三条线详情卡）与创建/编辑、CSV 导入两个弹窗；项目详情右栏新增入口卡（所有可访问用户可见）
- 新增文档 `docs/kb-platform/customization-ledger.md`

## Capabilities

### New Capabilities
- `customization-ledger`: 平台侧可写定制台账——条目生命周期（创建/编辑/删除/导入）、三元组唯一性、字段字典与归一规则、CSV 导入语义、代码关联修订的维护与跳转、权限与审计契约

### Modified Capabilities

（无——本 change 全部为新增能力，不改动既有 capability 的 spec 级行为。）

## Impact

- affected: packages/db（迁移+entity）、packages/shared（status 类型）、packages/kb-core（AuditKind）、apps/api（新模块+app.module 注册）、apps/web（新页面/组件/路由/入口卡）、docs/kb-platform
- 兼容性：纯增量（additive 迁移、新端点、新页面），既有端点与页面行为不变；已停用项目仅拦截新功能的写接口
- 与 2026-10-14 spec 的关系：取代其「平台只读渲染 index.json」半边；扫描管线将来若落地可作批量预填数据源
