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
- 可空后补：摘要（≤2000）、类别（表单固定下拉：简易定制/小定制/大定制；CSV 列与史前数据不受限）、客户名、状态（进行中 in_progress / 已发布 released / 已关闭 closed，默认进行中）、发布记录四字段（研发确认人 / 测试发布人 / 固件版本 / 发布日期，人工维护，发布系统接入后以其为准）、代码关联（修订号列表，每条目 ≤100）。文档关联仅经**平台上传件**（见下节；2026-10-28 起仓库路径/外链 `doc_links` 形态移除）。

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
定制号,型号,定制日期,类别,客户名,摘要,状态,研发确认人,测试发布人,固件版本,发布日期,关联版本
```

- **只新增跳过**：按归一后三元组匹配；库内已存在 → 整行跳过（**含关联版本列也不追认，绝不 UPDATE**）；文件内重复三元组 → 第一条为准。补关联走台账详情页单条添加。
- 多值列（型号、关联版本）：`;` 与 `；` 都接受；修订号可带 `r` 前缀。
- 「定制文档关联」列已随 doc_links 形态移除（2026-10-28）；历史导出的 13 列文件仍可导入——表头按名映射，该列自然忽略。
- 日期：`YYYY-MM-DD`，容忍 `YYYY/M/D` 与 `YYYYMMDD`（8 位紧凑格式，常见于把目录名顺手抄进 CSV）；格式对但日期不存在（如 `20260231`）逐行失败。
- 状态词：`进行中/已发布/已关闭`（也认 enum 值）。
- 编码：UTF-8（含 BOM）优先，失败自动按 GBK 解码（中文 Excel 导出常见）；再失败提示另存 UTF-8。
- 单次 ≤500 行；逐行结果报告：新建（展示键「号｜型号｜日期」）/ 跳过（已存在 / 文件内重复）/ 失败（行号 + 中文原因，行级独立事务不影响其他行）/ 警告（未同步修订未挂）。
- 模板：台账页「CSV 导入」弹窗内下载（带 BOM，防 Windows Excel 中文乱码）；「关联版本」列建议设为文本格式。

## 文件夹批量导入（建档 + 挂文档一次完成）

台账页工具栏「文件夹导入」：直接选一个本地文件夹，**先按根目录 `backlog.csv` 建档，再按三级目录把文件挂到对应条目**。适合一批定制动辄几十条目、上百文件的场景。

```
你选的文件夹/
├── backlog.csv                      ← 与 CSV 导入同 12 列（先建档）
└── 定制号/型号/定制日期/任意文件      ← 递归收集，挂到该三元组对应条目
    └── （可再嵌子目录）
```

- **提交形态**：浏览器原生文件夹选择（`webkitdirectory`），文件连同相对路径一起提交；后端不解压、无 zip 依赖。浏览器路径恒带首段文件夹名，后端统一剥掉首段后再按三级目录归属（与前端 `parseEntry` 同口径）。
- **先核对再提交**：选完文件夹先进入**待传清单**——逐文件列出「文件路径 / 归属条目（定制号｜型号｜日期）/ 大小 / 批次」，目录层级不对、日期非法或后缀不在白名单的当场标红并给原因。确认无误才提交。
- **自动分批**：前端按**累计 ≤40MB** 自动拆批（`BATCH_MAX_BYTES`）；单文件超 40MB 独占一批，50MB 上限仍由后端判定。**每一批都携带根 `backlog.csv`；若放了根 `filetypes.txt`，每批也携带**（后端对每批独立校验 CSV，重复提交幂等）。界面显示「将分 N 批提交」、整体进度与当前批序号，**用户无需手动分批，单个请求也不会撞 nginx 的 120m 代理硬顶**。
- **日期**：目录名的日期段 `20260703` 与 `2026-07-03` 都认（日期目录**不**接受 `2026/7/3`）。
- **子目录保留**：日期目录下再嵌的子目录会保留在展示文件名里（如 `水文版本/说明.doc`），列表可见、天然分组；下载保存名只取末段。重名判定按完整展示名：同目录同名跳过，不同子目录的同名文件可共存。
- **failed 语义 = 部分成功**：建档逐行独立、文件逐文件独立；失败只进报告，不阻塞其余。某批失败时已完成批次的文件已落库，界面会明确提示已完成几批。
- **整批拒绝**：文件总数 > 500（含 CSV）、路径含 `..` 或绝对路径、缺根目录 `backlog.csv`。
- **重复提交幂等**：已存在条目整行跳过；同条目下同路径同名文件跳过（`同名文件已存在`），不覆盖、不改名。
- **单项失败只跳该项**：单文件 >50MB、类型不在白名单、条目已有 20 个上传件 —— 沿用单文件上传的中文错误。白名单外后缀在**前端清单阶段**即被剔除（不发给后端），避免 multer 因单个未知后缀中止整批；系统垃圾文件（`desktop.ini`、`Thumbs.db`、`.DS_Store`、`~$` 锁文件）静默忽略。
- **条目必须来自 backlog.csv**：目录匹配不到条目不自动建空条目（报「定制条目不存在」）。
- **结果就地展示**：提交完成后同一张清单表原地填充每个文件的成功/跳过/失败与中文原因；建档结果只取第一批（后续批 CSV 全部 skipped），文件结果跨批拼接。
- 模板：弹窗内「下载模板」得到一个 zip（`backlog.csv` + `filetypes.txt` 注释示例 + 三级示例目录说明），示例目录上传前替换或删除。

### 包根 `filetypes.txt`（追加后缀）

当默认 30 后缀不够用时，可在**包根**（与 `backlog.csv` 同层）放一个 `filetypes.txt`，为本次导入追加允许的后缀（如 `crt,key,pem`）：

- 内容逗号或换行分隔；`#` 开头的行是注释；后缀大小写不敏感，前导 `.` 可写可不写。
- 编码兼容 UTF-8 与带 BOM 的 UTF-16LE/BE（Windows 记事本/PowerShell 默认可能是 UTF-16）。
- 有效白名单 = 环境变量 `KB_DOC_EXT_WHITELIST`（未配置时内置 30 后缀）∪ `filetypes.txt` 声明。
- **只对本次文件夹导入生效**，不落库、不影响单文件上传；`filetypes.txt` 本身不当作文档挂载、不计入文件数。
- 管理端全局放宽请改 `KB_DOC_EXT_WHITELIST`（见 deploy.md 变量表），而不是每个包都带 `filetypes.txt`。

## 平台上传件（customization-docs）

详情卡「定制文档」区**仅平台上传件一种形态**：文件本体由平台托管在 uploads 目录（`KB_UPLOAD_ROOT`，部署口径见 deploy.md），点文件名即流式下载（中文文件名 RFC 5987 编码不乱码）。**2026-10-28 起仓库路径 / 外链 `doc_links` 关联形态移除**（产品决策收缩为仅上传件），存量 doc_links 数据已由迁移 `1760000000019-DropCustomizationDocLinks` 随列清空（不可逆）。

- **两权限面**：台账面——admin / 项目管理员（可管理）看到上传/删除入口，**所有可访问用户**（名单内）对上传件可见、可下载（不可管理时列表照常、入口不渲染）；录入员面——录入页条目 expand 与编辑弹窗用的是**同一个上传组件**（同款行为），后端闸在 `created_by`：**仅自己创建的条目**可上传/删除（他人条目 404 同形）。
- **上传件明细字段**：文件名 / 大小 / 上传人 / 上传时间（接口另有 contentType；sha256 只存库不出 API 面）。
- **限制**（api 与 web 同源常量，`@kb/shared`）：单文件 ≤50MB（空文件拒绝）、30 后缀白名单（2026-10-28 扩图片/音视频/bin）`doc docx xls xlsx ppt pptx pdf txt md csv zip 7z rar jpg jpeg png bmp gif mp3 wav m4a flac ogg mp4 avi mkv mov m4v ts bin`、**魔数抽查**（头部字节与扩展名不符 → 400「文件内容与扩展名不符」；文本类 txt/md/csv 以头 4KB 含 0x00 判伪装）、每条目 ≤20 个（事务内 count + FOR UPDATE 行锁，防并发绕过）；一次只能上传一个文件；任一步失败暂存即回收（零残留）。白名单可由管理员用 `KB_DOC_EXT_WHITELIST` 全局调整；批量导入还可用包根 `filetypes.txt` 对**本次导入**临时追加（见上节）。
- **删除语义**：单删**即时**——事务删库行（审计 `doc-delete`）后 best-effort 删物理文件；物理删除失败（权限/磁盘）不报错、**留待孤儿清扫兜底回收**（deferred）。删除条目/项目则级联删全部库行，物理文件同样由清扫回收。
- **下载 410**：文案「文件已不在服务器上（可能已被清理），请联系管理员核对」= **行在盘缺**（元数据在、文件丢）。镜像规则贯穿设计：**盘无行删**（清扫只删库中无行的文件）、**行无盘不动库**（410 显式暴露，绝不静默回空文件）。
- **磁贴口径**：「无文档关联」= **无平台上传件**（`docFiles === 0`）即计入；表格「文档」列同口径显示上传件数。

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
| POST | `/admin/projects/:id/customizations/:cid/docs` | 上传平台文档（multipart 字段 `file`；白名单/魔数/≤50MB/每条目 ≤20） |
| POST | `/admin/projects/:id/customizations/docs/import-folder` | 文件夹批量导入（multipart 多文件 + 相对路径；每次请求须含根 `backlog.csv`，可选 `filetypes.txt`） |
| GET | `/customizations/doc-accept` | 上传后缀白名单运行时下发（登录即可；web 用于 `accept` 与预检，管理员改 `KB_DOC_EXT_WHITELIST` 后自动跟随） |
| GET | `/admin/projects/:id/customizations/:cid/docs` | 上传件列表 |
| GET | `/admin/projects/:id/customizations/:cid/docs/:docId/download` | 流式下载（行在盘缺 410） |
| DELETE | `/admin/projects/:id/customizations/:cid/docs/:docId` | 删除上传件（删行 + 删文件，清扫兜底；204） |

入口：项目详情页右栏「定制台账」卡 → `/projects/:id/customizations`（侧栏菜单归「项目」组）。

## 审计

`sync_events.kind = 'customization'`，detail 白名单（均含 `actor:{id,username,role}`）：

- `create/update/delete`：customId（+ models/customDate 定位三元组；update 含 `changed:[{field,from,to}]` 行级 diff；delete 含 `revisions:n`）
- `import`：total / insertedCount / skippedCount / failedCount + failed 明细（截前 50 条）
- `import-folder`：total（本批文件数）/ createdCount / fileOkCount / fileSkippedCount / fileFailedCount + filesFailed 明细（截前 50 条）
- `revision-add / revision-remove`：customId + revision
- `doc-upload / doc-delete`：filename + bytes（upload 另带 sha256 前 8 位；录入面带 `via:'entry'`）

## 数据表

`customizations`（三元组唯一 `ux_customizations_entry`、status CHECK、models 非空数组 CHECK；`doc_links jsonb` 列由迁移 `1760000000019-DropCustomizationDocLinks` 删除——存量数据随列清空，down 仅还原列形状不还原数据）与 `customization_revisions`（`(customization_id, revision)` 唯一、冗余 project_id 便于 join/反查），建表迁移 `1760000000016-CustomizationLedger`。平台上传件另表 `customization_docs`（`storage_key` 唯一 = uploads 根下的相对路径；FK 条目 ON DELETE CASCADE、`uploaded_by` FK users ON DELETE SET NULL；**只存元数据，文件本体在 uploads 目录**），迁移 `1760000000018-CustomizationDocs`——其 down=DROP TABLE 只清元数据行，物理文件留存待孤儿清扫回收。注意：service 走原生 SQL，UPDATE 语句显式 `updated_at = now()`；DATE 列出口一律 `to_char(...,'YYYY-MM-DD')`。

## 录入员面（customization-entry）

给**不接触任何项目**的专职定制录入员用的轻量入口（2026-10-26 追加）：

- **角色**：`customizer`（第三档，用户管理页建号）。该角色对平台一切项目侧/管理侧接口 403/404 同形，零项目白名单。
- **型号配置页** `/customization-models`（「管理」组，admin-only）：为各项目登记设备型号（如 fgv100 ↔ f9164-v200v2 / f9164-v200 / NVR120），支持单个添加、删除、批量粘贴、清空；归一 trim/去空/去重/排序，上限 50 项，空数组=清空。
- **录入页** `/customization-entry`（「协作」组，admin/customizer）：设备型号下拉（同名型号带项目名消歧）+ 定制号 + 日期必填，类别为固定下拉（简易定制/小定制/大定制，可空），其余属性可空后补（文档仅经平台上传件）；下方「我的条目」仅显示并仅允许编辑**自己创建**的条目（他人/存量条目 404 同形）。无修订关联、无 CSV、无全局浏览。
- **API**（顶层 `/customizations`，`@Roles('admin','customizer')`）：`GET models`（下拉数据，排除停用项目）/ `POST`（型号→项目解析：未登记 400、多命中须 projectId、命中停用 409；写 `created_by`）/ `GET mine` / `PUT :cid`（仅自己）/ `POST|GET entries/:cid/docs`、`GET entries/:cid/docs/:docId/download`、`DELETE entries/:cid/docs/:docId`（平台上传件，仅自己条目，与台账面同形、审计带 `via:'entry'`）。
- **归属语义**：条目新增 `created_by`（迁移 0017）；NULL=项目侧维护。admin 用录入面同样只看自己创建的（全量视图走项目侧台账页）。审计 detail 带 `via:'entry'` 区分操作来源。
- **台账表单下拉（2026-10-27 tweak）**：项目台账新建/编辑弹窗的类别为固定三值下拉；型号下拉列出**该项目已登记的设备型号**（型号配置页维护），保留手输兜底存量未登记值。

## FAQ

- **Excel 打开模板乱码**：模板已带 BOM；自己新建文件请用「CSV UTF-8」另存。
- **关联版本变成科学计数法**：Excel 会把长数字显示为科学计数法，导入前把该列设为文本格式。
- **录错了修订号**：详情页该修订行「移除」后重加。
- **同一定制号多型号/多批次**：各建一条（三元组不同即独立条目）；将来对接发布系统按号聚合时以 customId 分组。
