# 定制台账（customization-ledger）

平台侧**可写**的定制台账：每个项目下维护定制条目（手动创建 / CSV 批量导入），人工添加与修改关联的 SVN 提交修订号，点修订跳转对应 diff 查看代码修改。取代 2026-10-14 定制关联方案（`docs/superpowers/specs/2026-10-14-customization-code-linkage-design.md`）中「平台只读渲染 index.json」的半边——该方案的仓库扫描管线未实施；将来若落地，可作批量预填数据源。

## 权限

| 操作 | 平台管理员 | 名单内用户（项目管理员） | 名单外/未登录 |
|---|---|---|---|
| 读台账（列表/详情） | ✓ | ✓ | 404（同形防枚举） |
| 创建/编辑/删除/导入/修订关联 | ✓ | ✓ | 404 / 401 |

与评审人设置（review-routes）同口径。已停用项目：全部写接口 409「项目已停用，无法维护定制台账；请先恢复」，读不闸。

## 条目模型

- **唯一键是三元组（定制号 + 型号集合 + 定制日期）**：同一个定制号允许多行（型号或日期不同即独立条目）。型号由服务端统一 trim / 去空 / 去重 / 排序后落库与比较。
- 必填三项：定制号（≤64 字符，宽松校验，史前定制可填目录名）、型号（1–20 项）、定制日期（YYYY-MM-DD）。
- 可空后补：摘要（≤2000）、类别（表单固定下拉：简易定制/小定制/大定制；CSV 列与史前数据不受限）、客户名、状态（进行中 in_progress / 已发布 released / 已关闭 closed，默认进行中）、发布记录四字段（研发确认人 / 测试发布人 / 固件版本 / 发布日期，人工维护，发布系统接入后以其为准）、定制文档关联（≤50 条 `{路径或URL, 备注}`；http(s) 渲染为可点外链，svn 路径仅记录展示）、代码关联（修订号列表，每条目 ≤100）。

## 代码关联（修订）

- 添加入口：台账详情卡「**从提交历史选择**」弹窗——按说明关键词/作者检索 + 分页 + 多选勾选 + 批量挂载，已关联的修订置灰。
- 提交历史页（/history）有「**定制**」列：显示该修订关联到的全部定制（多个并列），点按标签跳台账页并自动定位选中该条目（`?focus=<id>`）。
- 修订合法性只在**写入时**校验（查 `commits` 表 `(project_id, revision)`，不建外键——commits 是同步管道派生缓存）。
- 单条添加：修订未同步 → 400 拒绝（防死链与错号；等同步完成后重试）。
- CSV 导入：修订未同步 → **条目照建、该关联跳过、逐行警告**（建档优先，关联后补）。
- 展示：每行 `r<N>` + 作者 · 日期 · 提交信息首行；点击跳 `/diff/:productSlug/:projectSlug?rev=N`（未落库时该页自动 202 轮询 worker 代拉）。修订被同步管道重建后 join 不上时显示「未同步」灰标不可点。

## CSV 导入

表头 12 列（顺序不敏感，缺「定制号」列整体报错）：

```
定制号,型号,定制日期,类别,客户名,摘要,状态,研发确认人,测试发布人,固件版本,发布日期,关联版本,定制文档关联
```

- **只新增跳过**：按归一后三元组匹配；库内已存在 → 整行跳过（**含关联版本列也不追认，绝不 UPDATE**）；文件内重复三元组 → 第一条为准。补关联走台账详情页单条添加。
- 多值列（型号、关联版本、定制文档关联）：`;` 与 `；` 都接受；修订号可带 `r` 前缀。
- 定制文档关联：项目相对路径（如 `doc/定制/FF0220200316NWH8-fg100-20261023/定制需求文档.doc`，须在项目工作副本内；词法校验拒 `..` 穿越/前导 `/`/反斜杠）或 http(s) 链接；点按跳浏览页查看文件。
- 日期：`YYYY-MM-DD`，容忍 `YYYY/M/D`；状态词：`进行中/已发布/已关闭`（也认 enum 值）。
- 编码：UTF-8（含 BOM）优先，失败自动按 GBK 解码（中文 Excel 导出常见）；再失败提示另存 UTF-8。
- 单次 ≤500 行；逐行结果报告：新建（展示键「号｜型号｜日期」）/ 跳过（已存在 / 文件内重复）/ 失败（行号 + 中文原因，行级独立事务不影响其他行）/ 警告（未同步修订未挂）。
- 模板：台账页「CSV 导入」弹窗内下载（带 BOM，防 Windows Excel 中文乱码）；「关联版本」列建议设为文本格式。

## API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/admin/projects/:id/customizations` | 列表（含 revisions，join commits 元数据） |
| POST | `/admin/projects/:id/customizations` | 新建（撞三元组 409） |
| PUT | `/admin/projects/:id/customizations/:cid` | 编辑（全量提交；可改三元组，撞 409） |
| DELETE | `/admin/projects/:id/customizations/:cid` | 删除（级联删修订关联，204） |
| POST | `/admin/projects/:id/customizations/import` | CSV 行导入（rows JSON，逐行结果） |
| POST | `/admin/projects/:id/customizations/:cid/revisions` | 添加修订 `{revision}`（未同步 400） |
| DELETE | `/admin/projects/:id/customizations/:cid/revisions/:rev` | 删除修订关联 |

入口：项目详情页右栏「定制台账」卡 → `/projects/:id/customizations`（侧栏菜单归「项目」组）。

## 审计

`sync_events.kind = 'customization'`，detail 白名单（均含 `actor:{id,username,role}`）：

- `create/update/delete`：customId（+ models/customDate 定位三元组；update 含 `changed:[{field,from,to}]` 行级 diff；delete 含 `revisions:n`）
- `import`：total / insertedCount / skippedCount / failedCount + failed 明细（截前 50 条）
- `revision-add / revision-remove`：customId + revision

## 数据表

`customizations`（三元组唯一 `ux_customizations_entry`、status CHECK、models 非空数组 CHECK、doc_links jsonb）与 `customization_revisions`（`(customization_id, revision)` 唯一、冗余 project_id 便于 join/反查），迁移 `1760000000016-CustomizationLedger`。注意：service 走原生 SQL，UPDATE 语句显式 `updated_at = now()`；DATE 列出口一律 `to_char(...,'YYYY-MM-DD')`。

## 录入员面（customization-entry）

给**不接触任何项目**的专职定制录入员用的轻量入口（2026-10-26 追加）：

- **角色**：`customizer`（第三档，用户管理页建号）。该角色对平台一切项目侧/管理侧接口 403/404 同形，零项目白名单。
- **型号配置页** `/customization-models`（「管理」组，admin-only）：为各项目登记设备型号（如 fgv100 ↔ f9164-v200v2 / f9164-v200 / NVR120），支持单个添加、删除、批量粘贴、清空；归一 trim/去空/去重/排序，上限 50 项，空数组=清空。
- **录入页** `/customization-entry`（「协作」组，admin/customizer）：设备型号下拉（同名型号带项目名消歧）+ 定制号 + 日期必填，类别为固定下拉（简易定制/小定制/大定制，可空），其余属性与文档关联可空后补；下方「我的条目」仅显示并仅允许编辑**自己创建**的条目（他人/存量条目 404 同形）。无修订关联、无 CSV、无全局浏览。
- **API**（顶层 `/customizations`，`@Roles('admin','customizer')`）：`GET models`（下拉数据，排除停用项目）/ `POST`（型号→项目解析：未登记 400、多命中须 projectId、命中停用 409；写 `created_by`）/ `GET mine` / `PUT :cid`（仅自己）。
- **归属语义**：条目新增 `created_by`（迁移 0017）；NULL=项目侧维护。admin 用录入面同样只看自己创建的（全量视图走项目侧台账页）。审计 detail 带 `via:'entry'` 区分操作来源。
- **台账表单下拉（2026-10-27 tweak）**：项目台账新建/编辑弹窗的类别为固定三值下拉；型号下拉列出**该项目已登记的设备型号**（型号配置页维护），保留手输兜底存量未登记值。

## FAQ

- **Excel 打开模板乱码**：模板已带 BOM；自己新建文件请用「CSV UTF-8」另存。
- **关联版本变成科学计数法**：Excel 会把长数字显示为科学计数法，导入前把该列设为文本格式。
- **录错了修订号**：详情页该修订行「移除」后重加。
- **同一定制号多型号/多批次**：各建一条（三元组不同即独立条目）；将来对接发布系统按号聚合时以 customId 分组。
