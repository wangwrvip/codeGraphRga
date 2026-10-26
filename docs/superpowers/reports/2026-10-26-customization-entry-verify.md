# 验证报告：customization-entry（full 模式）

- 日期：2026-10-26 · 分支：feature/20261026/customization-entry · base-ref：94972ad
- verify_mode：full（18 任务、两份 delta spec、跨 api/web/shared/kb-core/db 五端）

## Summary

| 维度 | 结果 |
|---|---|
| Completeness | 18/18 任务 `[x]`；两份 delta（entry 5 Requirement / ledger MODIFIED 1）全部有实现证据 |
| Correctness | 5/5 + 1/1 Requirement 覆盖；14+4 个 Scenario 均有对应验证 |
| Coherence | 设计 5 决策 + §3 配置页修订全部落实；评审 Critical/Important 已修复并实证 |

## 验证证据（全部 2026-10-26 当日实跑）

| 命令/手段 | 结果 | 留档 |
|---|---|---|
| `pnpm test:unit` | 132 文件 / **1431 用例全绿**（新增 25：assertRole 2 + projects-models 3 + createAs/via 3 + entry service 9 + 角色隔离 7 + entry-view-model 4；含评审回归 3） | comet check verify `.comet/checks/8d893de6-….log`（修复前）+ 修复后全量复跑 |
| `pnpm build`（全仓） | exit 0 | comet check build `.comet/checks/d62afaff-….log`（评审修复后重跑） |
| 迁移 0017 revert→migrate | 双向通过；psql 核对 `projects.models ARRAY NOT NULL` 与 `customizations.created_by INTEGER NULL FK ON DELETE SET NULL` | 会话终端 |
| curl API E2E 全矩阵 | 角色三档建号/登录；型号登记归一（`[" f9164-v200 ",…]`→`["NVR120","f9164-v200"]`）；下拉聚合排停用同名消歧；创建链路六分支（未登记 400/多命中 400/带 projectId 201/三元组 409/项目不匹配 400/日期归一）；mine 只见自己；编辑自己 200、他人 NULL 与不存在 404 同形；customizer×既有端点 403/404；user→/customizations 403；admin 代用；审计 `via=entry` 区分；**评审修复后：customizer 项目清单 []、评审 total:0、订阅 404、白名单写入口 400「定制录入员不可加入项目白名单」、admin 对照全量正常** | 会话终端 |
| Playwright UI 走查（chromium-1187） | **8 断言全过**：admin 型号配置页登记（tags 回显）→ customizer 登录（菜单可见性：定制录入 ✓/型号配置 ✗、角色标签「定制录入员」）→ 下拉 label 带项目名 → 新增落 FGV100 台账（我的条目带项目名）→ 编辑弹窗保存 → 直接访问管理页被守卫弹回 | 截图 `/tmp/kb-e2e/shots/e01-e03` |
| `pnpm smoke` | PASS（扩展后新鲜复跑） | 会话终端 |

## Requirement ↔ 证据对照

1. **customizer 角色与准入隔离**：role-isolation.spec 7 用例（元数据钉住 + RolesGuard 直打 + canAccess + 服务层列表/订阅/白名单回归）+ curl 实证矩阵
2. **项目设备型号登记**：projects-models.spec 3（403 零查库/归一/清空与上限）+ INFRA_FIELDS 七字段锚点更新 + curl 归一实证
3. **型号下拉与项目解析**：entry service spec（聚合排停用排序 + 六分支）+ E2E 实证
4. **我的条目与编辑边界**：spec（mine SQL 参数、404 同形、委托 update via:'entry'）+ E2E（admin NULL 条目对照）
5. **录入页面**：Playwright 8 断言
6. **ledger MODIFIED（created_by）**：customizations spec 3（createAs $14=actor.id、create NULL、via 键有/无）

## 评审与修复记录（build 阶段 standard 审查）

- 审查结论 **No / 必须修复**：1 Critical（角色扩档穷举性——9 处 `role === 'user'` 二值分支使 customizer 在无 `:id` 无 `@Roles` 列表路由落入 admin 分支：全量项目清单/跨项目评审列表/任意项目订阅）+ 1 Important（白名单可接纳 customizer）+ 4 Minor。
- 修复：根因式（9 处统一改 `role !== 'admin'`，与 visibleProjectIds/canAccess 白名单语义天然对齐）+ 白名单写入口 400 + 选人器过滤 + web 菜单收敛（检索/问答/评审对 customizer 隐藏）+ 3 个服务层回归用例 + picker 锚点更新；修复后全量回归 + curl 实证（见上表）。
- 走查另修复既有缺口：logout 不重置 authState 缓存（换账号角色残留）。

## Issues

- CRITICAL：无（已修复）
- WARNING：无
- SUGGESTION：① updateOwn 编辑不重新校验型号登记（计划内有意决策，型号可改为未登记值——将来可加校验）；② listModels SELECT 两列未用（死列）；③ spec `ACTOR ? 7 : 0` 写法晦涩；④ MCP 端 types.ts 把 customizer 映射为 user 侥幸安全（潜伏，建议显式三态）

## 结论

全部检查通过，Ready for archive。delta spec 与 Design Doc（含 §3 配置页修订）一致，无漂移。
