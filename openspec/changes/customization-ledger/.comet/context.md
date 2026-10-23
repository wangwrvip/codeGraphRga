# Comet Design Handoff

- Change: customization-ledger
- Phase: design
- Mode: compact
- Context hash: 7423e1c14f9ee21ccc850b68f704965dd521235fa6dd18265f1e2ce766962c5b

Generated-by: comet-handoff.sh
Task hash policy: task-content-v1. Read tasks.md for live completion; excerpts are design-time context.

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/customization-ledger/proposal.md

- Source: openspec/changes/customization-ledger/proposal.md
- Lines: 1-27
- SHA256: 88af08594940dc61a8171827abdcb7b07873f8cfe2f212647ea36284c70a71ee

```md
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

```

## openspec/changes/customization-ledger/design.md

- Source: openspec/changes/customization-ledger/design.md
- Lines: 1-42
- SHA256: a0ea528a613224260def31e6f6258ca0c9618051550032dcdb110bc362efb5e2

```md
# 设计（高层框架）

> 深度技术设计见本 change 的 Design Doc（`docs/superpowers/specs/2026-10-23-customization-ledger-design.md`）；本文件记录关键架构决策。

## 决策 1：平台库建表，不走仓库 index.json

原方案（2026-10-14）「仓库扫描生成 index.json + 平台只读渲染」的管线从未实施，且团队要求可写。数据落平台 Postgres（customizations + customization_revisions 两张表），不读仓库文件。扫描管线将来若落地，可作为批量预填源。

## 决策 2：三元组唯一，号不再是主键

用户拍板「定制号+型号+定制日期」匹配去重，三项必填。同号允许多行；models 由服务端归一（trim/去空/去重/排序）后参与 PG 数组相等与唯一约束 `(project_id, custom_id, models, custom_date)`。将来对接发布系统按号聚合时以 customId 分组。

## 决策 3：修订不 FK commits，写入时校验、读取时 LEFT JOIN

commits 是同步管道派生缓存（会重建），挂 FK 等于让同步失败有权炸人工数据。未同步修订分场景：单条添加 400（防死链与错号不可区分）；导入条目照建+行级警告（建档价值优先，重导会被 skip 语义挡住）。

## 决策 4：diff 跳转零新增后端

点修订跳既有 `/diff/:productSlug/:projectSlug?rev=N`（CommitDiffView + `GET /projects/:id/commits/:rev/diff`，未落库 202 轮询 worker 代拉）。

## 决策 5：CSV 前端解析、服务端逐行校验

前端只做解码（TextDecoder utf-8 fatal → GBK 回退，readAsText 默认行为对坏字节静默替换不可用）、RFC 4180 解析与中文表头映射，字段原样字符串提交；归一与校验收口在 service（单一事实源，逐行报告与 class-validator 整体 400 的契约冲突由此规避）。行级独立事务：一行失败只回滚该行。

## 决策 6：复用既有授权/审计/闸门模板

授权与停用 409 照 review-routes / sync.controller 口径（类级 @Roles('admin') 兜底 + 方法级 @Roles('admin','user') + ProjectAccessGuard + assertEnabled）；service 走 DATA_SOURCE 原生 SQL（UPDATE 显式 updated_at=now()，DATE 出口 to_char）；审计新增 kind `customization`（≤16 字符免迁移）。

## 数据流

```
CSV 文件 → 前端解码/解析/表头映射 → rows JSON（原样字符串）
       ↘ 手动表单（三元组必填）→ CustomizationPayload
                ↓
   POST /admin/projects/:id/customizations[/import]
                ↓
   service 逐行归一校验 → 三元组比对 → INSERT（绝不 UPDATE）→ 修订同步校验
                ↓
   customizations / customization_revisions ← LEFT JOIN commits（author/date/message）
                ↓
   台账页表格+详情卡 → 点修订 → /diff/:product/:project?rev=N
```

```

## openspec/changes/customization-ledger/tasks.md

- Source: openspec/changes/customization-ledger/tasks.md
- Lines: 1-39
- SHA256: 524dec2a2385162070a05b3db6e7c85c9aefb84ac4a5e8aee89fef8d62f7c2cb

```md
# 任务清单（补挂：实现与验证均已完成，按实际落地逐项勾选）

## 1. 数据层

- [x] 迁移 1760000000016-CustomizationLedger：customizations（三元组唯一 + status/models CHECK + doc_links jsonb）与 customization_revisions（(customization_id,revision) 唯一），注册进 data-source.ts；down/up 双向验证
- [x] entity 两枚（customization / customization-revision）登记进 entities/index.ts 数组与导出两段
- [x] packages/shared/src/customizations.ts：CUSTOMIZATION_STATUSES / CustomizationStatus
- [x] packages/kb-core AuditKind 追加 'customization'（13 字符免迁移）

## 2. API（apps/api/src/customizations/）

- [x] dto.ts：Create/Update（三元组必填形状闸）、AddRevision、ImportCustomizationsDto（rows unknown[] + 500 上限）
- [x] service.ts：list/create/update/remove/importRows/addRevision/removeRevision；归一收口（customId trim、models 去重排序、日期 YYYY/M/D 容忍、状态词映射）；assertWritable 409；requireEntry 404；修订同步校验（单条 400/导入警告）；UPDATE 显式 updated_at=now()；DATE 出口 to_char
- [x] controller.ts：7 端点，import 路由先于 :cid；类级 admin 兜底 + 方法级 admin/user + ProjectAccessGuard；DELETE 204
- [x] module.ts 注册进 app.module.ts
- [x] customizations.service.spec.ts：23 用例（审计白名单键断言、409 零审计、导入绝不 UPDATE 断言、未同步 400 零写入、updated_at=now() 断言、停用 409 等）

## 3. Web

- [x] api.ts 追加 7 请求函数与视图类型
- [x] ledger-view-model.ts + spec：筛选/搜索/磁贴统计/diffUrl/firstLine/isHttpLink
- [x] ledger-csv.ts + spec：decodeCsvText（utf-8 fatal→gbk 回退）/parseCsv（RFC 4180 子集）/gridToRows（表头映射、缺定制号列报错）/TEMPLATE_CSV（BOM）
- [x] CustomizationFormDialog.vue：三元组必填、型号 multiple allow-create、发布记录与文档关联可空后补
- [x] CustomizationImportDialog.vue：选文件→预览→确认→逐行结果四步（footer 为 dialog 直接子节点）
- [x] CustomizationLedgerView.vue：磁贴/工具栏/表格/三条线详情卡/修订行内添加删除；onSaved 原地 Object.assign 防选中丢失
- [x] routes.ts + routes.spec.ts：/projects/:id/customizations 路由与菜单归一断言（nav 零改动）
- [x] ProjectDetailView.vue 右栏「定制台账」入口卡（不依赖 canManage）

## 4. 文档

- [x] docs/kb-platform/customization-ledger.md：权限矩阵、字段字典、CSV 规范、API 一览、审计白名单、FAQ

## 5. 验证

- [x] pnpm build 全仓通过；pnpm test:unit 1396 用例全绿（新增 40：api 23 + web 17）
- [x] 迁移 revert→migrate 双向验证；表结构与约束核对
- [x] curl API E2E：创建归一/409/同号多行/必填中文 400/修订添加与未同步 400/混合导入逐行报告/update diff=6 字段/审计落库/删除 204+404/列表 join 元数据；测试数据清理
- [x] Playwright UI 走查（chromium headless）：登录→入口卡→新建→加修订（作者消息展示）→点修订跳 diff（r4161 缓存渲染）→CSV 导入预览与逐行结果→刷新→UI 删除（确认框）；12 断言全过，截图 /tmp/kb-e2e/shots/
- [x] 冒烟 pnpm smoke 通过（api 健康、pg/redis、worker 队列）

```

## openspec/changes/customization-ledger/.openspec.yaml

- Source: openspec/changes/customization-ledger/.openspec.yaml
- Lines: 1-2
- SHA256: 54c2a6955b514abf783374521da3b6364c1d6b221970ad9faa7124a7e1124528

```md
schema: spec-driven
created: 2026-10-23

```

## openspec/changes/customization-ledger/specs/customization-ledger/spec.md

- Source: openspec/changes/customization-ledger/specs/customization-ledger/spec.md
- Lines: 1-56
- SHA256: 7a4e7143afcae097229586e8ad6c1049fe221b03776ff50ba6b623548435a46b

```md
## ADDED Requirements

### Requirement: 定制条目数据模型与三元组唯一性
条目 SHALL 以三元组（定制号 + 型号集合 + 定制日期）在项目内唯一；同一定制号 MUST 允许多行（型号或日期不同即独立条目）。型号集合 MUST 由服务端统一 trim/去空/去重/排序后落库与比较。定制号、型号（≥1 项）、定制日期三项 MUST 必填；号只做非空与长度（≤64 字符）宽松校验（史前定制可为目录名）。

#### Scenario: 归一后落库
- **WHEN** 新建条目提交型号 `[" V9 ","V8","V9"]` 与日期 `2024/3/9`
- **THEN** 落库型号为 `["V8","V9"]`、日期归一为 `2024-03-09`

#### Scenario: 撞三元组
- **WHEN** 新建或编辑后的三元组与项目内既有条目相同
- **THEN** 返回 409「相同定制号、型号、日期的条目已存在」，零写入零审计

#### Scenario: 同号多行
- **WHEN** 以同一定制号、不同型号再次创建
- **THEN** 创建成功，台账中同号各成一行

### Requirement: 权限、停用闸与审计
读写面 MUST 与评审人设置同口径：平台管理员与名单内项目管理员可写，名单外 404 同形「项目不存在」，未登录 401。已停用项目全部写接口 MUST 返回 409，读接口不闸。全部写操作 MUST 写审计 `sync_events.kind='customization'`，detail 白名单含 actor 三件套，绝不落敏感材料。

#### Scenario: 停用项目写入
- **WHEN** 已停用项目的任意台账写接口被调用
- **THEN** 返回 409「项目已停用，无法维护定制台账；请先恢复」

#### Scenario: 审计行级 diff
- **WHEN** 编辑条目仅修改摘要与发布记录
- **THEN** 审计 detail.changed 仅包含变化字段

### Requirement: CSV 批量导入（只新增跳过）
CSV MUST 由前端解码（UTF-8 优先、GBK 回退、剥 BOM）与解析（RFC 4180 子集、中文表头映射）为 rows JSON 提交；字段校验与归一 MUST 全部在服务端逐行执行。已存在三元组 MUST 整行跳过（含关联版本列也不追认，绝不 UPDATE）；文件内重复三元组以第一条为准。结果 MUST 逐行报告四类：新建（展示键「号｜型号｜日期」）、跳过（已存在/文件内重复）、失败（行号+中文原因，行级独立事务不阻塞他行）、警告（修订未同步未挂关联）。单次上限 500 行。

#### Scenario: 混合行导入
- **WHEN** 导入含新行、库内已存在行、缺定制号行、状态词非法行、修订未同步行
- **THEN** 返回 新建1/跳过1(已存在)/失败2(含行号)/警告(未同步修订未挂)，且全程未发出 UPDATE

#### Scenario: 模板下载
- **WHEN** 在导入弹窗点「下载模板」
- **THEN** 得到前置 BOM 的 12 列中文表头 CSV（无示例数据行）

### Requirement: 代码关联修订与 diff 跳转
修订关联 MUST 人工维护且只在写入时校验（不 FK 到 commits）。单条添加时修订未同步进 commits MUST 400 拒绝；导入时未同步 MUST 条目照建、关联跳过进警告。读取时 MUST LEFT JOIN commits 展示作者/日期/消息，join 不上显示「未同步」灰标不可点；已同步修订点按 MUST 跳转 `/diff/:productSlug/:projectSlug?rev=N`（复用既有 202 轮询代拉链路）。每条目修订数上限 100。

#### Scenario: 添加未同步修订
- **WHEN** 详情页输入尚未同步进知识库的修订号并添加
- **THEN** 400「修订 rN 尚未同步进知识库…」，零写入

#### Scenario: 点修订看代码修改
- **WHEN** 详情卡点击已同步修订行
- **THEN** 跳转 diff 页并渲染该修订的代码差异

### Requirement: 台账页面与入口
web MUST 提供 `/projects/:id/customizations` 台账页：磁贴统计（总数/进行中/已发布/已关闭 + 无文档/无代码关联计数）、搜索与状态筛选、表格与三条线详情卡（定制文档/代码关联/发布记录）。项目详情页右栏 MUST 提供对所有可访问用户可见的入口卡。文档关联是记录性展示：http(s) 渲染外链，svn 路径为 mono 文本。

#### Scenario: 全链路走查
- **WHEN** 登录后经项目详情入口卡进入台账，完成新建、添加修订、点修订跳 diff、CSV 导入、删除
- **THEN** 每步 UI 反馈与数据一致（Playwright 12 断言全过）

```
