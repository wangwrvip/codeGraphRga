---
comet_change: customization-ledger
role: technical-design
canonical_spec: openspec
archived-with: 2026-10-23-customization-ledger
status: final
---

# 定制台账（平台侧可写）技术设计

> 背景与字段级裁决见 open 阶段产物（proposal / specs / design）；本文档是深度技术细化。实现已完成并验证——本文档与实现一致，含实现期发现与修正。

## 1. 数据层

迁移 `packages/db/src/migrations/1760000000016-CustomizationLedger.ts`（down/up 双向验证）：

- `customizations`：三元组唯一约束 `ux_customizations_entry (project_id, custom_id, models, custom_date)`；`models TEXT[] CHECK (array_length>=1)`；`custom_id CHECK (<> '')`；`custom_date DATE NOT NULL`；`status CHECK (in_progress|released|closed)`；`doc_links JSONB DEFAULT '[]'`（**实现补全**：open 阶段表单有文档关联但 DDL 漏列）；`ix_customizations_project_status` 二级索引；三元组索引以 (project_id, custom_id) 打头兼做按号前缀查询
- `customization_revisions`：`(customization_id, revision)` 唯一；冗余 `project_id`（join commits 不绕父表 + 反查）；`ix_customization_revisions_project_rev`；**不 FK commits**（同步管道派生缓存，会重建）

entity 两枚照 review-route.entity.ts 风格登记（service 走原生 SQL，entity 是元数据锚点）。`created_by` 不建（审计 detail.actor 承载）；无软删除。

## 2. 归一规则（service 单一实现）

- `customId`：trim，空/纯空格 400，≤64 字符；**不做 FF 正则**（史前目录名合法）
- `models`：逐项 trim、去空、去重、**排序**（PG 数组相等按元素与顺序，排序保证约束判定稳定），空数组 400，≤20 项
- 日期：`YYYY-MM-DD` 与 `YYYY/M/D`（Excel 产物）都收，UTC 构造回验防 2024/2/30，归一后落库；DATE 出口一律 `to_char`（node-pg 把 DATE 解析成本地零点 Date，直接回传时区漂移）
- 状态词：`进行中/已发布/已关闭` 与 enum 值都收，空默认 in_progress，未识别 400
- 修订号：剥 `r/R` 前缀严格正整数

## 3. API 契约

`@Controller('admin/projects')` 类级 `@Roles('admin')` 兜底 + 方法级 `@Roles('admin','user')` + `ProjectAccessGuard`（名单外 404 同形）；import 路由声明先于 `:cid`。写方法前置 `assertWritable`（项目不存在 404 / 停用 409「项目已停用，无法维护定制台账；请先恢复」），读不闸。

| 方法 | 路径 | 备注 |
|---|---|---|
| GET | `/:id/customizations` | LEFT JOIN commits 补 author/date/message |
| POST | `/:id/customizations` | 撞三元组 409（预检 + 23505 catch 双保险） |
| PUT | `/:id/customizations/:cid` | 全量提交；可改三元组；UPDATE 显式 `updated_at=now()` |
| DELETE | `/:id/customizations/:cid` | 级联删修订；204 |
| POST | `/:id/customizations/import` | rows unknown[] + ArrayMaxSize(500) 形状闸 |
| POST | `/:id/customizations/:cid/revisions` | 未同步 400；重复 409；超 100 400 |
| DELETE | `/:id/customizations/:cid/revisions/:rev` | 不存在 404 |

审计 `kind='customization'`：create/update(changed 行级 diff)/delete(revisions:n)/import(counts+failed 截 50)/revision-add/remove；actor 三件套。

**实现期修正**：importRows 的 forEach→for 循环转换中，行内 `return` 曾误成整个方法 return（丢结果）——改 `continue`；已由单测钉住语义。

## 4. CSV 导入

前端（`ledger-csv.ts` 纯函数）：`TextDecoder('utf-8',{fatal:true})` 失败回退 GBK（readAsText 默认对坏字节静默替换不可用）；RFC 4180 子集状态机（引号/`""`/CRLF/空行）；中文表头按名映射（列序不敏感，缺「定制号」列整体报错）；模板 `﻿` BOM + 12 列表头、无示例行。

服务端逐行：文件内重复三元组第一条为准（duplicate-in-file）；库内已存在整行跳过（exists）**绝不 UPDATE（含关联版本不追认）**；必填缺失/日期非法/状态词未识别/修订号非法 → 行失败（行号+中文原因，行级独立事务不阻塞他行）；修订未同步 → 条目照建 + warnings；并发同三元组 unique 兜底报 skipped。

## 5. Web

- 路由 `/projects/:id/customizations`（静态段不受 /browse 通配影响；nav `['/projects','/']` 零改动归一「项目」菜单）
- 台账页：4 磁贴 + 缺口小字 / 搜索 + 状态 chips / el-table 7 列（操作列 `@click.stop`，highlight-current-row）/ sticky 详情卡三条线（文档:URL 外链|mono 路径；代码关联:rN+作者·日期·首行，未同步灰标不可点；发布记录:kv 四行）
- `onSaved` **原地 Object.assign**：splice 替换行对象会让 el-table 清当前行 → current-change(null) → 详情面板丢选中（实现期 UI 走查发现的真实 bug）
- 弹窗：Element Plus 2.9 el-select 新版 placeholder 是 span、input 初始 is-hidden（先点 wrapper 再输入）；el-dialog `#footer` 必须直接子节点（嵌 v-if 分支会崩编译器）
- canManage = isAdmin || 项目可加载（平台无独立只读层，白名单即项目管理员——同评审人设置口径）

## 6. 测试与验证（全部已执行）

api fake ds 单测 23（含「导入绝不发 UPDATE」「未同步 400 零写入」「UPDATE 含 updated_at=now()」「审计 detail 键=白名单」断言）；web 纯函数 17；迁移 down/up；curl API E2E 全链路；Playwright headless UI 走查 12 断言（chromium-1187，截图留档）；pnpm build 全仓 + 1396 单测 + pnpm smoke。

## 7. 遗留与后续

- 发布系统接入后：release 四字段降级旁证、按 customId 聚合多行条目
- 扫描管线若将来落地：作批量预填源（导入 API 可直接复用）
- commit_diffs 未缓存的修订点击跳 diff 依赖 worker 在跑（202 轮询），属平台既有行为

## 8. Build 阶段范围扩展（2026-10-23 用户追加）

- **修订选择器**：详情卡「从提交历史选择」弹窗（新组件 CustomizationPickerDialog）——检索复用 /commits 的 q（message ILIKE）/author 过滤 + 分页 + 多选；已关联置灰；确认后逐条 addRevision（复用未同步 400/重复 409 语义）。手输修订号入口移除。
- **历史页定制反查**：history.service.commits 在 reviewIds 批查旁增加 customization_revisions JOIN customizations 批查（同款有界 ANY 查询），CommitItem 增 `customizations: [{id, customId, models, customDate}]`；HistoryView 新列 tag 点按 → `/projects/:id/customizations?focus=<id>`；台账页 onMounted/watch focus 查询参数 → setCurrentRow + 滚动定位。
- **文档关联项目相对路径**：normalizeDocRefs 词法校验（非 http(s) 的 ref：拒 `..` 段/前导 `/`/空段/`\\`）；详情卡路径渲染为 router-link 到 `/browse/:product/:project/<path>`（浏览页自有 404 态承担「未同步/不存在」展示，不做事前存在性校验——目录树是同步快照）；CSV 增第 13 列「定制文档关联」（分号多值，note 空）。
