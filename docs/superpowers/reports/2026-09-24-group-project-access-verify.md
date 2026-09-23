# group-project-access 验证报告（verify，full 模式）

- 日期: 2026-09-24
- verify_mode: full（scale 判定：14 任务 / 1 capability / 75 变更文件，三项均超阈值）
- base-ref: 06a97974287951dafcd9ca924fde65b3f33040a7 ｜ 验证时 HEAD: 7b20f5c
- 前序证据链: T13 全量回归 89d41b7 → 最终全分支审查（0 CRITICAL/0 MAJOR/3 MINOR）→ 修复轮 7b20f5c → scoped 复审 PASS → build guard 全 PASS（fead7ba，含全仓 `pnpm -r build`）

## Summary

| 维度 | 状态 |
|---|---|
| Completeness | tasks.md 14/14 勾选、0 残留；delta spec 5 Requirement 全部有实现 |
| Correctness | 12 Scenario 全过（新鲜证据 100/100 集测 + 1017/1017 单测 + 冒烟 PASS）；proposal 目标全满足 |
| Coherence | 实现符合 openspec design.md 高层方案与 Design Doc 守卫集中制；无 delta/design 漂移 |

**0 CRITICAL / 0 WARNING / 0 SUGGESTION** — 通过，可进入归档。

## 检查项明细（full 模式 7 项）

1. **tasks.md 全部完成** ✅ 14/14 `[x]`、0 `[ ]`（2026-09-24 grep 实证）；plan 文件 14 任务同步全勾。
2. **符合 design.md 高层设计** ✅ 守卫集中制（ProjectAccessGuard × 6 用户侧控制器 + 三处列表 service 过滤 + MCP 面显式过滤）、PUT /admin/projects/:id/access 全量替换 + 级联删订阅、存量收紧零回填——最终全分支审查逐项核实成立。
3. **符合 Design Doc** ✅ 核心语义面经 fable 全分支审查确认：默认封闭零回填、404 同形防枚举、admin 短路、级联删订阅在事务内、审计 detail 白名单（无密码/邮箱明文）、In([]) 不可达、viewer fail-open 不可达、migration 可回滚、MCP 三工具过滤。
4. **能力规格场景全过** ✅ 5 Requirement / 12 Scenario → 名单管理（T7 11 用例）、默认封闭（list/body 集测）、统一拦截（matrix 22 用例 + mcp 5 用例）、存量收紧（T1 零回填 + T7 未配置态 + guide D5）、管理界面（T11 + T14 六项验收 HTTP 级全过）。
5. **proposal 目标满足** ✅ 白名单制上线（项目默认仅 admin 可见、逐项目添加用户）、REST+MCP 统一拦截不泄露存在性、管理界面落 ProjectDetailView、停用用户保留名单。
6. **delta spec 与 Design Doc 无矛盾** ✅ 关键语义（停用保留、404 同形）双源 grep 一致；build 期无 Spec Patch（T11「停用」事件系派发简报转述失真，实现对照权威产物裁定，spec 未动）。
7. **关联文档可定位** ✅ Design Doc（docs/superpowers/specs/2026-09-23-group-project-access-design.md）、Plan（docs/superpowers/plans/2026-09-23-group-project-access.md）、使用说明（docs/kb-platform/project-access-guide.md，T14 交付）均在库。

## 新鲜测试证据（2026-09-24，验证当日，HEAD=7b20f5c）

| 项 | 结果 |
|---|---|
| `pnpm test:unit` | **1017/1017 绿**（99 文件；基线 1014 + 修复轮新增 3） |
| 本 change 9 集成 spec（串行） | **100/100 全过**：list 4 + body 17 + admin 11 + matrix 22 + qa 12 + subscriptions 13 + sync-trigger 6 + mcp-project-access 6 + mcp-tools 9 |
| `API_URL=127.0.0.1:3100 pnpm smoke` | **PASS**（api 健康、pg/redis up、worker 已连队列） |
| 全仓构建 `pnpm -r build` | **PASS**（build guard fead7ba：10/11 workspace 项目，web/api/worker/mcp/kb-core 全过） |

修复轮（7b20f5c）独立复审另跑过单测+qa+matrix 同绿；最终审查与复审全程只读零源码触碰。

## 非阻断接受项（记录理由与影响）

| 项 | 理由 | 影响 |
|---|---|---|
| verifyPat 不滤 disabled（最终审查 F2，MINOR） | 预存在于 main、上一 change 验证报告已正式接受（MINOR #3 转后续）；本 change 实为收窄（MCP 面新增名单闸） | 停用账号的存量 PAT 经 MCP 仍可访问其名单内项目；建议与既有 backlog 合流立独立小 change |
| fileDiff `.then()` 链（M3-T5） | 最终审查复核功能等价、纯风格 | 无功能影响；不再 churn 鉴权文件 |
| main 既有 11 例集成失败 | 基线测试债（history-diff 202 ×4 + 重暴露 diff-202 ×4 + 迁移栈 ×3），T13 以 base-ref worktree 动态复现实证与本 change 零交集 | 归后续 change 清偿；本 change 准则「清单外新增失败=0」已满足 |

## 遗留提示（交归档确认闸）

- **浏览器交互走查（tasks.md 5.1 的交互实证）**：六项验收已 HTTP 级全过；dev 全栈在跑，可随时以 3 测试账号（wushichuan/wangwenrong/wangzhiqiang）浏览器复走查（it-paa-accept 夹具已保留）。
- **products/surveillance/it-paa-accept 合成夹具**（T14 验收暂留，含 DB 项目行 id=6）：走查后可删除，随归档闸交用户决定。
- **ops-mcp-1 容器旧镜像**：MCP 新行为手测需 `--build` 重建（集成测试已背书）；guide 升级须知已记录。
- 部署顺序 migration → api → web；上线瞬间存量项目对普通用户不可见为预期行为（guide D5）。

## 结论

**verify PASS**。正确性、安全、边界经最终全分支审查 + 唯一修复轮 + scoped 复审闭环；Completeness/Correctness/Coherence 三维度 0 CRITICAL/0 WARNING/0 SUGGESTION。建议进入归档。
