# 任务清单（补挂：实现与验证均已完成，按实际落地逐项勾选）

## 1. 数据层

- [x] 迁移 1760000000016-CustomizationLedger：customizations（三元组唯一 + status/models CHECK + doc_links jsonb）与 customization_revisions（(customization_id,revision) 唯一），注册进 data-source.ts；down/up 双向验证 <!-- comet-task:3daee942-377b-4d40-9f45-d34f460c858f -->
- [x] entity 两枚（customization / customization-revision）登记进 entities/index.ts 数组与导出两段 <!-- comet-task:f1d0e836-3758-4033-a94f-dc4578f4df9b -->
- [x] packages/shared/src/customizations.ts：CUSTOMIZATION_STATUSES / CustomizationStatus <!-- comet-task:468051af-bbf7-447d-b8a3-8490b49f1231 -->
- [x] packages/kb-core AuditKind 追加 'customization'（13 字符免迁移） <!-- comet-task:1686f836-5ac0-43a2-b4d0-7991a5a6f7a2 -->

## 2. API（apps/api/src/customizations/）

- [x] dto.ts：Create/Update（三元组必填形状闸）、AddRevision、ImportCustomizationsDto（rows unknown[] + 500 上限） <!-- comet-task:4f61d747-0f07-423c-b4ce-1ae111f295dd -->
- [x] service.ts：list/create/update/remove/importRows/addRevision/removeRevision；归一收口（customId trim、models 去重排序、日期 YYYY/M/D 容忍、状态词映射）；assertWritable 409；requireEntry 404；修订同步校验（单条 400/导入警告）；UPDATE 显式 updated_at=now()；DATE 出口 to_char <!-- comet-task:03b30488-0b82-4883-8c36-e0ecf0878a19 -->
- [x] controller.ts：7 端点，import 路由先于 :cid；类级 admin 兜底 + 方法级 admin/user + ProjectAccessGuard；DELETE 204 <!-- comet-task:a3d2fdc2-8b63-497f-8069-6be41bdc2355 -->
- [x] module.ts 注册进 app.module.ts <!-- comet-task:b8fa8073-76ac-49ff-88c8-71cd84b8632a -->
- [x] customizations.service.spec.ts：23 用例（审计白名单键断言、409 零审计、导入绝不 UPDATE 断言、未同步 400 零写入、updated_at=now() 断言、停用 409 等） <!-- comet-task:6d7aa3bc-d994-419a-b046-c1a135092d13 -->

## 3. Web

- [x] api.ts 追加 7 请求函数与视图类型 <!-- comet-task:03af6a3f-39f9-4a3f-8d3b-37d1a5db4103 -->
- [x] ledger-view-model.ts + spec：筛选/搜索/磁贴统计/diffUrl/firstLine/isHttpLink <!-- comet-task:f94f012c-cc90-43a2-bc5a-00501a40769c -->
- [x] ledger-csv.ts + spec：decodeCsvText（utf-8 fatal→gbk 回退）/parseCsv（RFC 4180 子集）/gridToRows（表头映射、缺定制号列报错）/TEMPLATE_CSV（BOM） <!-- comet-task:bad3c4f3-9ad3-49a0-a355-f46ca480c9b0 -->
- [x] CustomizationFormDialog.vue：三元组必填、型号 multiple allow-create、发布记录与文档关联可空后补 <!-- comet-task:d388e408-df78-424e-9ad8-422ec8c38020 -->
- [x] CustomizationImportDialog.vue：选文件→预览→确认→逐行结果四步（footer 为 dialog 直接子节点） <!-- comet-task:fcfca575-1af3-492f-9d4a-eb5c5577439f -->
- [x] CustomizationLedgerView.vue：磁贴/工具栏/表格/三条线详情卡/修订行内添加删除；onSaved 原地 Object.assign 防选中丢失 <!-- comet-task:245824ae-2c35-4db2-8c3c-9398ff6f560a -->
- [x] routes.ts + routes.spec.ts：/projects/:id/customizations 路由与菜单归一断言（nav 零改动） <!-- comet-task:f1ae9878-caa3-49a6-b2b6-b892efa27344 -->
- [x] ProjectDetailView.vue 右栏「定制台账」入口卡（不依赖 canManage） <!-- comet-task:31777542-12eb-4c5a-a740-95423a852bff -->

## 4. 文档

- [x] docs/kb-platform/customization-ledger.md：权限矩阵、字段字典、CSV 规范、API 一览、审计白名单、FAQ <!-- comet-task:6bf82eee-84bb-40c3-9933-d0e8624b4145 -->

## 5. 验证

- [x] pnpm build 全仓通过；pnpm test:unit 1396 用例全绿（新增 40：api 23 + web 17） <!-- comet-task:f4dbc11c-b5fd-4caa-9a34-3031c49f08cc -->
- [x] 迁移 revert→migrate 双向验证；表结构与约束核对 <!-- comet-task:6ad596e8-9838-4606-821a-ceec8563bc34 -->
- [x] curl API E2E：创建归一/409/同号多行/必填中文 400/修订添加与未同步 400/混合导入逐行报告/update diff=6 字段/审计落库/删除 204+404/列表 join 元数据；测试数据清理 <!-- comet-task:ec56223b-1c44-49b1-af8a-76eaf30336ca -->
- [x] Playwright UI 走查（chromium headless）：登录→入口卡→新建→加修订（作者消息展示）→点修订跳 diff（r4161 缓存渲染）→CSV 导入预览与逐行结果→刷新→UI 删除（确认框）；12 断言全过，截图 /tmp/kb-e2e/shots/ <!-- comet-task:73156307-225a-4f7b-b612-a04f77415bad -->
- [x] 冒烟 pnpm smoke 通过（api 健康、pg/redis、worker 队列） <!-- comet-task:2a30486b-80bd-43eb-a8dd-b0e320c34720 -->

## 6. 扩展（build 阶段范围扩展，用户 2026-10-23 追加；实现与验证已完成）

- [x] api：GET /projects/:id/commits 每条附 customizations 反查（批查 customization_revisions JOIN customizations，无则空数组） <!-- comet-task:c007ca89-4886-48ad-be49-a9300b178821 -->
- [x] api：normalizeDocLinks 词法校验（项目相对路径：拒 ../ 穿越、前导 /、空段、反斜杠；http(s) 保留外链形态） <!-- comet-task:5917551b-af43-414c-b3fa-a6cc8dbfaf78 -->
- [x] api+web：CSV 增第 13 列「定制文档关联」（分号多值 → docLinks，note 空）；模板/表头/映射/导入行同步 <!-- comet-task:a5ac4144-f3f9-469c-b149-a6f89aa9ec1b -->
- [x] web：CustomizationPickerDialog（检索 q/作者 + 分页 + 多选 + 已关联置灰 + 批量挂），替换详情卡手输修订号 <!-- comet-task:03b1cd84-9a60-4d11-9d3b-a894291a4df9 -->
- [x] web：详情卡文档路径可点跳 /browse；HistoryView 新增「定制」列（tag 点按跳台账 ?focus=<id>）；台账页支持 ?focus 定位选中（reload/focus 统一 setCurrentRow，修掉数组替换丢选中的同类 bug） <!-- comet-task:0a13897e-47f8-4b17-9923-bd25a528bde5 -->
- [x] 测试与文档：spec 补用例（穿越拒绝、13 列映射、原型链回归）、docs/kb-platform/customization-ledger.md 同步；全量回归 + Playwright 13 断言 <!-- comet-task:2bfb5923-76e2-4423-9445-3e1af2ea9fa7 -->
