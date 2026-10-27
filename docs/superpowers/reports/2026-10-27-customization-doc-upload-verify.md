# 验证报告 — customization-doc-upload

- Change: customization-doc-upload（full workflow）
- 分支: feature/20261027/customization-doc-upload；base-ref 289ab64；验证时 HEAD e781431
- verify_mode: full（规模评估 65 文件 > 8 阈值）；verify_failures: 0
- 日期: 2026-10-27

## Summary

| 维度 | 结果 |
|---|---|
| Completeness | 16/16 任务勾选（openspec apply 解析 remaining=0）；6 需求 / 15 场景全覆盖（13 全证 + 2 记录在案的部分验证/空集，见 W1/W2） |
| Correctness | 全部需求有实现与测试证据；live curl 矩阵 13 项（11 直接过 + 2 缺陷修复后复验 4/4）；无 CRITICAL/IMPORTANT |
| Coherence | design.md D1–D7 全部落实；深度 Design Doc 一致（4 处记录在案的加性/接受偏差，无未记录漂移）；代码模式经 7 个任务级 reviewer + 终审确认 |

**结论：0 CRITICAL / 2 WARNING（均为部署期核验与 spec 措辞层面，已记录）——验证通过，可归档。**

## 证据命令（verify 阶段实跑）

| 命令 | 结果 |
|---|---|
| `pnpm test:unit` | 140 文件 / **1525/1525 passed**（exit 0） |
| `pnpm build`（comet guard verify 前置，HEAD=e781431 实跑） | 全包 Done，ALL CHECKS PASSED |
| `openspec instructions apply --change customization-doc-upload --json` | progress: total 16 / complete 16 / remaining 0 |

## Completeness

- tasks.md 16/16 勾选（含 6.1 全量验证）；build 期 16 个计划任务全部按 subagent-driven 流程完成并逐任务勾选验证（task-checkoff 全 PASS）。
- 三份 delta spec（customization-docs / customization-entry / customization-ledger）需求全部有对应实现（映射见下）。

## Correctness — 需求/场景 → 证据映射

### customization-docs（ADDED）

| 需求/场景 | 证据 |
|---|---|
| 存储模型与目录布局 | 迁移 0018（表结构逐字对齐，Task 1 reviewer ✅）；DocStorageService 根解析/绝对键（Task 3 reviewer ✅，路径段全服务端生成 codegraph 证实）；`KB_UPLOAD_ROOT` 默认 tmpdir 可运行（unit） |
| — 同号多变体隔离 | Task 9 unit「同名文件两条目键位互不覆盖」+ 目录按 cid 分层 |
| — 业务字段编辑不搬文件 | storage_key 只含主键段（构造性满足）；update 流程零触 docs 行（既有矩阵回归） |
| 上传行为与限制 | 两阶段落盘 + FOR UPDATE + count≤20 + 审计（Task 4 reviewer 10/10 ✅）；中文 400×5 文案逐字（Task 7 reviewer + Task 16 live）；「任一步失败回收」含 precheck（终审 N2 修复 9087588） |
| — 成功上传 | Task 16 live R1/R3（两面 201、列表行、审计 detail 中文 filename+bytes+via:entry 直查证实） |
| — 超限与类型拒绝 | Task 16 live：60MB→400 超限中文、.exe→400 白名单逐字、零落盘零审计；multer 自回收 + filter 双保险（Task 7 reviewer 源码级核实） |
| 下载行为 | StreamableFile + RFC 5987 + Content-Length（Task 5 controller 复核 + Task 7 reviewer）；410 中文（unit + 设计镜像规则） |
| — 中文文件名下载 | 缺陷#1 修复后复验 R1 PASS：`filename*` 与 `quote(原名)` 逐字节一致、内容 `cmp` 一致（mojibake 已修，7f3c89e） |
| 删除与生命周期 | 事务删行+审计→best-effort unlink（Task 5 unit 含 unlink 失败路径；缺陷#2 DELETE 元组修复后 live R2 PASS：204、行删、盘文件 unlink 证实、复删 404）；CASCADE（迁移）；清扫五道闸 + 删前重查闭 TOCTOU（Task 6 reviewer 6/6 + 终审 N1 修复） |
| — 单删与兜底 | unlink 失败 best-effort unit 用例 + sweep 存在性（live R4：七字段齐全、库内文件未误删） |
| 两条权限面 | 台账面守卫/409/404/读不闸（Task 7 reviewer）；录入面 created_by 404 同形 + 路由顺序（Task 8 reviewer 7/7，@nestjs/core 源码核实断言有效）；customizer 零项目侧能力（端点面设计） |
| — 录入员边界 | Task 9 unit 三面 404 + Task 16 live |
| — 停用闸 | unit 六写方法 409 + live（409 写 / 列表下载不阻） |
| 经 web 前端的可达性 | nginx 60m 恰 1 处且在 `/api/`（Task 14 静态断言）；compose 渲染：api 挂卷+白名单、worker/mcp 无卷；备份口径 deploy.md |
| — 大文件经 web | **W1**：vite 代理等效路径 >1MB PASS（Step 16.5）；8080 nginx 30MB 未活证（网络代理不可达，compose 无法重建）——静态配置正确，部署期核验（已记 tasks.md 终审记录） |

### customization-entry（MODIFIED）

| 需求/场景 | 证据 |
|---|---|
| 我的条目与编辑边界（docs 端点族同口径） | Task 8 四薄委托全走 created_by 闸（reviewer 7/7）；修订关联不在本端点族（控制器面审查） |
| — 上传件边界 404 同形+零写入 | Task 9 unit（零插库零审计断言）+ live |
| 录入页面 | Task 12：expand 行 + 编辑弹窗 docs 区（13 行最小接入，复用 Task 11 组件）；类别/型号下拉与无全局入口为既有回归 |
| — 录入走查/类别下拉 | 既有 Playwright 回归 + Task 16 UI 走查链路全通 |
| — 录入员上传文档 | Task 16 live R1 entry 面（中文名上传→列表→下载一致） |

### customization-ledger（MODIFIED）

| 需求/场景 | 证据 |
|---|---|
| 台账页面与入口 | 磁贴双空口径（Task 11 view-model + Task 13 unit 6 例）；三形态并存（Task 11 组件 + UI 走查）；canManage 上传/删除入口；入口卡/下拉既有 |
| — 全链路走查 | 既有 Playwright 12 断言 + Task 16 UI 走查（10 截图）链路全通 |
| — 表单下拉形态 | 既有（本变更未触表单本体） |
| — 上传件三形态并存 | Task 11/13 unit + UI 走查；仅 doc_links 有值不计入「无文档关联」（unit 钉死） |
| — 上传件管理权限 | **W2**：场景在实现权限模型下为空集——`canManage = isAdmin ∨ 项目可加载`，与 customization-docs spec R5「平台管理员与项目名单内管理员可用」同口径；Task 16 实证「可访问但非管理」用户不存在（名单内即管理员、名单外整页 404）。spec 措辞不自洽，非行为缺口 |

## Coherence

- **design.md D1–D7**：全部落实（D1 bind mount+默认值 / D2 主键路径段+randomUUID / D3 表+相对键 UNIQUE / D4 FileInterceptor 磁盘直写+StreamableFile+410 / D5 删除顺序+清扫双载体 / D6 端点族零新守卫 / D7 nginx+compose+备份）。
- **深度 Design Doc**（docs/superpowers/specs/2026-10-27-customization-doc-upload-design.md，存在且关联）：实现一致。记录在案的偏差 4 处（均加性或已裁定接受）：① SweepReport 增 `running` 字段（§7 字段表未列，文档已收录）；② multer 补 @kb/api 直依赖（pnpm 严格布局必需，类型仍走本地 d.ts）；③ precheck 回收（终审 N2 修复后与 §2「任一步失败回收」完全一致）；④ filename* 单引号不转义（终审 N5，接受理由记 tasks.md 终审记录）。
- **delta spec ↔ Design Doc 无未记录矛盾**（检查项 6 通过，无漂移决策点）：build 期未修改 delta spec；上述偏差均有对应记录。
- **代码模式一致性**：fake DataSource/$N 标注、house 风格、中文文案收口——7 个任务级 reviewer + 终审（0 CRITICAL / 5 NON-CRITICAL：4 修 1 接受）确认。

## Issues

### CRITICAL（0）

无。

### WARNING（2，均已记录、不阻塞归档）

1. **W1 部署期待核验**：`customization-docs` R6 场景「经 web 8080 上传 30MB」未在本机活证（网络代理不可达导致 compose 无法重建；vite 代理等效路径 >1MB 已过、nginx 60m 配置静态断言正确）。**建议**：服务器部署后用 30MB 样本经 web 前端上传核验一次（与 tasks.md 终审记录的 >60MiB 边界核验合并做）。
2. **W2 spec 措辞不自洽**：`customization-ledger`「上传件管理权限」场景的前提用户（可访问但非 admin/项目管理员）在平台权限模型下不存在，与 `customization-docs` R5 的访问口径矛盾。**建议**：归档合并 main spec 时将该场景措辞对齐 docs spec 口径（或改为「canManage=false 时入口不出现」的组件级表述）。

### SUGGESTION（0）

无（build 期终审 NON-CRITICAL 已全部处置：N1–N4 修复于 9087588，N5 接受理由记 tasks.md）。

## 最终评定

**无 CRITICAL 问题；2 条 WARNING（部署期核验与 spec 措辞层面，处置方式已记录）。验证通过，可进入归档。**

- 修复回环史：Task 16 发现 2 缺陷（mojibake / DELETE 元组）→ 修复 7f3c89e → 复验 4/4；终审 5 NON-CRITICAL → 4 修 1 接受 9087588。全程 verify_failures=0（build 阶段内闭环，未触发 verify-fail）。
- 交付提醒（随归档输出）：服务器侧需镜像重打（api+web）、迁移 0018 必跑、预建 uploads 目录、备份范围扩为 PG 卷+uploads、W1 部署期核验。
