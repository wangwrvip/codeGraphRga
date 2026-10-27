# customization-ledger Specification

## Purpose
TBD - created by archiving change customization-ledger. Update Purpose after archive.

## Requirements

### Requirement: 定制条目数据模型与三元组唯一性
条目 SHALL 以三元组（定制号 + 型号集合 + 定制日期）在项目内唯一；同一定制号 MUST 允许多行（型号或日期不同即独立条目）。型号集合 MUST 由服务端统一 trim/去空/去重/排序后落库与比较。定制号、型号（≥1 项）、定制日期三项 MUST 必填；号只做非空与长度（≤64 字符）宽松校验（史前定制可为目录名）。条目 SHALL 新增 `created_by`（可空引用 users；存量行 NULL=项目侧维护、仅项目侧可编辑；全局面创建时写当前用户，构成录入员的唯一可见与可编辑边界）。

#### Scenario: 归一后落库
- **WHEN** 新建条目提交型号 `[" V9 ","V8","V9"]` 与日期 `2024/3/9`
- **THEN** 落库型号为 `["V8","V9"]`、日期归一为 `2024-03-09`

#### Scenario: 撞三元组
- **WHEN** 新建或编辑后的三元组与项目内既有条目相同
- **THEN** 返回 409「相同定制号、型号、日期的条目已存在」，零写入零审计

#### Scenario: 同号多行
- **WHEN** 以同一定制号、不同型号再次创建
- **THEN** 创建成功，台账中同号各成一行

#### Scenario: 归属写入
- **WHEN** 全局面（/customizations）创建条目
- **THEN** created_by=当前用户；项目侧（/admin/projects/...）创建的条目 created_by 保持 NULL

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

修订添加入口 MUST 为台账内的「从提交历史选择」弹窗：检索（复用 /commits 的 q/作者过滤）+ 分页 + 多选勾选 + 批量挂；已关联该条目的修订行 MUST 置灰不可再选。

#### Scenario: 添加未同步修订
- **WHEN** 通过任何路径（含批量挂）关联尚未同步进知识库的修订号
- **THEN** 400「修订 rN 尚未同步进知识库…」，零写入

#### Scenario: 点修订看代码修改
- **WHEN** 详情卡点击已同步修订行
- **THEN** 跳转 diff 页并渲染该修订的代码差异

#### Scenario: 从提交历史勾选
- **WHEN** 在选择弹窗按消息关键词检索，勾选多条未关联修订并确认
- **THEN** 所选修订逐条挂到当前条目，已关联的修订行置灰且勾选不含其内

### Requirement: 提交历史的定制反查与定位
历史页（GET /projects/:id/commits）每条提交 MUST 附带其关联到的定制清单（id/号/型号/日期，一次批查，无则空数组）；前端历史页 MUST 新增「定制」列展示（多个并列），点按单个定制 MUST 跳转台账页并定位选中该条目（?focus=<id>）。

#### Scenario: 历史页看反向关联
- **WHEN** 某修订被 2 个定制条目关联
- **THEN** 历史页该行「定制」列显示 2 个定制号标签，点按任一跳台账并选中对应条目

### Requirement: 定制文档关联（项目相对路径优先）
文档关联 ref 的主形态 MUST 是**项目相对路径**（如 `doc/定制/FF0220200316NWH8-fg100-20261023/定制需求文档.doc`），指向项目工作副本内的文件/目录；词法校验 MUST 拒绝 `..` 穿越、前导 `/`、空段与反斜杠；http(s) URL 仍可作外链形态。渲染：路径 MUST 可点跳 `/browse/:productSlug/:projectSlug/<path>`（浏览页自有不存在态），URL 开新窗。CSV MUST 支持「定制文档关联」列（分号多值，note 留空）。

#### Scenario: 路径点按
- **WHEN** 详情卡点击文档关联 `doc/定制/xxx/需求.doc`
- **THEN** 跳转浏览页该路径

#### Scenario: 穿越拒绝
- **WHEN** 提交 `../etc/passwd` 或 `/trunk/文档/...` 形态的 ref
- **THEN** 400 中文报错拒绝

### Requirement: 台账页面与入口

web MUST 提供 `/projects/:id/customizations` 台账页：磁贴统计（总数/进行中/已发布/已关闭 + 无文档/无代码关联计数——「无文档关联」MUST 以 doc_links 与平台上传件**均为空**为判据）、搜索与状态筛选、表格与三条线详情卡（定制文档/代码关联/发布记录）。详情卡「定制文档」线 MUST 三形态并存展示：仓库相对路径（跳 /browse）、http(s) 外链（开新窗）、平台上传件（文件名/大小/上传人/时间列表，可下载）；可管理（admin/项目管理员）时 MUST 提供上传与单文件删除入口。项目详情页右栏 MUST 提供对所有可访问用户可见的入口卡。新建/编辑弹窗的**类别 MUST 为固定下拉**（简易定制 / 小定制 / 大定制，可清空）；**型号 MUST 以下拉选择该项目已登记的设备型号**（projects.models）为主，保留 allow-create 兜底存量未登记值。

#### Scenario: 全链路走查

- **WHEN** 登录后经项目详情入口卡进入台账，完成新建、添加修订、点修订跳 diff、CSV 导入、删除
- **THEN** 每步 UI 反馈与数据一致（Playwright 12 断言全过）

#### Scenario: 表单下拉形态

- **WHEN** 打开台账新建/编辑弹窗
- **THEN** 类别为三值可清空下拉（简易定制/小定制/大定制）；型号选项来自该项目登记型号，手输未登记值仍可创建（兜底不丢存量）

#### Scenario: 上传件三形态并存

- **WHEN** 某条目同时有仓库路径 ref、外链 URL 与两个平台上传件
- **THEN** 详情卡文档区三类各自渲染（路径跳浏览页 / URL 开新窗 / 上传件列出元数据并可下载），互不影响；仅 doc_links 有值时磁贴「无文档关联」计数不包含该条目

#### Scenario: 上传件管理权限

- **WHEN** 普通可访问用户（非 admin/项目管理员）查看详情卡
- **THEN** 上传件可见可下载，但上传与删除入口不出现
