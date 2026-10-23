# 验证报告：customization-ledger（full 模式）

- 日期：2026-10-23 · 分支：feature/20261023/customization-ledger · base-ref：77004af
- verify_mode：full（29 任务 > 3；实现未提交，工作树 diff 即验证输入——dirty-worktree 协议情形 1）

## Summary

| 维度 | 结果 |
|---|---|
| Completeness | 29/29 任务 `[x]`；7/7 Requirement 有实现证据 |
| Correctness | 7/7 Requirement 覆盖；14/14 Scenario 有对应验证证据 |
| Coherence | 6 项高层决策与 Design Doc §8 扩展全部落实；无 spec↔design 矛盾 |

## 验证证据（本报告引用的全部为 2026-10-23 当日实跑）

| 命令 | 结果 | 留档 |
|---|---|---|
| `pnpm test:unit` | 127 文件 / **1400 用例全过**（新增 44：api 31 + web 13） | comet check verify：`.comet/checks/2a477191-….log` |
| `pnpm build`（全仓） | exit 0 | comet check build：`.comet/checks/b6fbae84-….log` |
| `pnpm --filter @kb/db migration:revert && pnpm migrate` | down/up 双向通过；`cardinality(models)>=1` CHECK 实测拒绝空数组（psql 直插报约束违规） | 会话终端 |
| curl API E2E（登录→建→409→同号多行→必填中文 400→修订挂载/未同步 400→混合导入逐行报告→update diff=6 字段→审计落库→删 204/404→列表 join） | 全部符合预期；测试数据已清理 | 会话终端 |
| Playwright UI 走查（chromium-1187 headless，dev api 3120 + vite 5173） | **13 断言全过**：登录→入口卡→新建（含文档路径）→**从提交历史勾选挂 r4161**→详情展示作者·日期·消息→点修订跳 `/diff/...?rev=4161` 渲染→**文档路径点按跳 /browse**→**历史页「定制」列点按跳台账 ?focus 定位**→CSV 导入预览/逐行结果→刷新→UI 删除（确认框） | 截图 `/tmp/kb-e2e/shots/`（11 张）+ 脚本 `/tmp/kb-e2e/walkthrough.mjs` |
| `API_URL=… pnpm smoke` | PASS（api 健康、pg/redis、worker 队列）——扩展代码后新鲜复跑 | 会话终端 |

## Requirement ↔ 证据对照

1. **三元组唯一与归一**：单测「归一后落库/撞三元组 409/同号不同型号」+ E2E 实测（`[" V9 ","V8","V9"]`→`["V8","V9"]`、`2024/3/9`→`2024-03-09`）。
2. **权限/停用闸/审计**：单测「停用 409/审计 detail 键=白名单/diff 仅变化字段」；控制器 7 端点逐一挂 `@Roles('admin','user')`+`ProjectAccessGuard`（评审员实地核对）；审计行 E2E 后 psql 查验。
3. **CSV 只新增跳过**：单测断言**全程零 UPDATE 语句**；E2E 混合行四类报告逐字核对；UI 走查含 GBK/预览/结果面板。
4. **代码关联与 diff 跳转**：单测「未同步 400 零写入/重复 409/上限 100」；UI 走查 picker 勾选挂载 + 点按跳 diff 渲染。
5. **提交历史定制反查**（扩展）：types/service 批查装配；UI 走查历史页 tag 点按 → `?focus` 定位选中。
6. **文档关联项目相对路径**（扩展）：单测穿越/绝对路径/反斜杠拒绝 + 合法路径落库；UI 走查点按跳浏览页。
7. **页面与入口**：UI 走查入口卡（详情页）→台账页全流程；routes.spec 路由与菜单归一断言。

## 评审与修复记录（build 阶段 standard 审查 + 扩展后回归）

- 审查结论「With fixes」的 3 项 Important 全部修复：`__proto__` 状态字原型链守卫（+回归用例）、`array_length` 死约束改 `cardinality`（迁移未提交期内修正，实测生效）、计划文档 DDL 改 as-built；Minor 4/5/6/8 一并修复。
- 实现期自检出并修复 3 个真实缺陷：importRows 的 forEach→for return/continue、onSaved splice 丢选中、reload 数组替换丢选中（后两个均由 UI 走查发现，统一以 `setCurrentRow` 收口）。

## Issues

- CRITICAL：无
- WARNING：无
- SUGGESTION：① 修订 100 上限的 check-then-insert 竞态（并发可略超，评审 Minor#7 备查）；② CSV 引号内多行单元格会使「物理行号」语义近似（RFC 4180 固有）；③ MCP `kb_svn_history` 未附定制反查（本轮非目标，将来可按需补）

## 结论

全部检查通过，Ready for archive。delta spec 与 Design Doc（含 §8 扩展节）一一对应，无漂移。
