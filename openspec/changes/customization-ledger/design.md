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
