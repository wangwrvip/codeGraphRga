# 验证报告：multi-reviewer-consensus

- change：multi-reviewer-consensus（classic，zh-CN）
- 验证模式：**full**（`comet state scale` 判定：11 任务 >3、2 delta capability >1、51 变更文件 >8——三阈值全超）
- base-ref：ebbd4f07af65643adf5fb2e953c2fede2690c220（plan frontmatter）
- HEAD：b5d3a390（收尾检查点至 16e23a6，工作区 clean）
- 验证时间：2026-09-24；verify_failures=0

## Summary

| 维度 | 状态 |
| --- | --- |
| Completeness（完整性） | 11/11 任务全勾；2 capability 全部 requirement 有实现证据 |
| Correctness（正确性） | 17 个 delta scenario 全部有实现+测试证据；相关 IT 全绿 |
| Coherence（一致性） | design.md D1-D8 全部遵循；delta spec 与 Design Doc 无矛盾（build 期零 spec 改动） |

**结论：全项 PASS，可进入归档。**

## 七项检查（full 模式）

### 1. tasks.md 全部任务已完成 ✓
`openspec/changes/multi-reviewer-consensus/tasks.md` 逐行解析：11/11 为 `- [x]`，零未勾选项。（勾选过程每项均经 `comet state task-checkoff` 工具验证或通用步骤行号直检，记录于 SDD ledger。）

### 2. 实现符合 openspec/changes/multi-reviewer-consensus/design.md 高层设计 ✓
| 决策 | 实现证据 |
| --- | --- |
| D1 逐人表态表（评审×评审人唯一、结论+时间+可选评论、聚合写路径即时计算、不可撤回） | migration 1760000000010（`review_verdicts` + `ux_review_verdicts_review_user`）；`aggregate` 纯函数即时聚合；无撤回端点 |
| D2 单端点 transition、`to`=我的表态、首表态隐式 reviewing、权限仅 assignee（admin 兜底废止）、409/403 | `reviews.service.ts` transition 改造；固定次序 404→终态409→403→23505→409；`FOR UPDATE` 行锁 |
| D3 开放面方案 A（方法级 `@Roles('admin','user')`+`ProjectAccessGuard`、名单外 404 同形、服务层校验不变） | review-routes controller 两方法挂载；matrix IT 断言 404 同形 diff 为空 |
| D4 设置卡形态（名单走 PATCH 面 + 路由走 GET/PUT、受限选人、canManage 门控） | ProjectDetailView「评审人设置」卡片；wiring pins 5+5 例 |
| D5 自动订阅（幂等补订、仅删代建、自建不动、失败不阻塞） | `reviewer_subscription_links.owns_subscription`；`syncReviewerSubscriptions(Safe)`；**并集不变式**（用户被自动订阅 ⇔ 其在默认名单 ∪ 任一现存路由成员）经 fix-dispatch-union（b3bea16）对齐需求原义 |
| D6 remind 过滤已表态、escalate 不变 | `pendingRemindRecipients` 差集纯函数；escalate 零 diff |
| D7 存量兼容（单人退化、终态零改动、无回填） | 单人指派 IT 用例；aggregate 按当前 assignee_ids 快照 |
| D8 review-routes PUT 审计（kind='review-routes'、白名单、无敏感材料） | `writeAudit` 同业务事务；detail 白名单四键字面量 |

### 3. 实现符合 Design Doc ✓
`docs/superpowers/specs/2026-09-24-multi-reviewer-consensus-design.md`：§2 SQL 与 migration 逐字一致（1.1 审查核）；§3 状态机次序与 aggregate 语义（1.2 任务级审查 + review-fix 去重计数）；§4 权限/订阅/卡片（2.1/2.2/4.2）；§5 worker 差集（3.1）；§8 文档（5.1 + b5d3a39 收口）。唯一实质偏差（订阅单面收敛 vs §2.3 并集口径）经 5.1 审查 IMPORTANT → Ruling 修实现不改文档 → fix-dispatch-union 修复 + scoped re-review APPROVED——实现已回到 Design Doc 口径，非漂移。

### 4. 能力规格场景全部通过 ✓
**code-review-workflow（10 scenario）**：自动建评审（路由多评审人全员指派+各自通知，full-loop 13/13）、状态流转（逐人落库+聚合+定稿通知+超时任务撤销，reviews-state IT）、全票通过（两人先后通过中间保持非终态）、一票否决（立即 rejected）、非指派表态被拒（含 admin 403，full-loop ⑦）、重复表态 409、单人退化、评审页逐人进度（detail verdicts/assignees + web 进度区）、路由命中（首条命中全员指派，引擎零改动）、超时提醒（仅未表态）、超时升级（最多一次）、项目管理员维护设置（matrix IT）、自动订阅（reviewer-subscriptions IT 5 例 + 跨面回归 2 例）——全部有对应集成用例且收尾实跑全绿。
**kb-admin-management（7 scenario）**：前 5 项为 project-admin-delegation 已交付面的复述（零回退，全量 IT 绿）；「项目管理员维护评审人路由」「名单外评审人设置同形拦截」为本 change 新增面，matrix IT 覆盖（读写语义与 admin 一致、404 同形 diff 为空）。

### 5. proposal.md 目标已满足 ✓
What Changes 五项全部交付：多人全票共识状态机（BREAKING 语义，同 change 内 web 联动）、逐人表态落库+评审页进度交互、评审人设置面（UI+权限开放）、评审人自动订阅、超时提醒差集。Non-Goals 全部守住（无评审人组、无多数决、AI 无表态权、无重开、路由引擎零改动）。存量兼容口径按 proposal 兑现（单人 pending 自然兼容、终态不动、无回填）。

### 6. delta spec 与 design doc 无矛盾 ✓
`git log ebbd4f0..HEAD -- openspec/changes/multi-reviewer-consensus/{specs,proposal.md,design.md}` 为空——**build 期零 spec 增量修改**，无漂移检测面；handoff hash 不一致仅源于 tasks.md 勾选演变（预期）。Design Doc §2.3 并集口径与 delta scenario「设置进名单**或**路由 → 自动订阅」一致，实现经 fix-dispatch-union 已对齐。

### 7. 关联设计文档可定位 ✓
`docs/superpowers/specs/2026-09-24-multi-reviewer-consensus-design.md` 存在（12155 字节，2026-09-24 14:42）。

## 验证证据（编排方本 session 实跑）

| 命令 | 结果 |
| --- | --- |
| `pnpm test:unit` | **1103/1103 全绿**（109 文件，exit 0） |
| `pnpm --filter @kb/web build` | 绿（vue-tsc + vite ✓ built in 7.84s；chunk>500kB 警告为既有） |
| 相关 IT 6 文件（`KB_IT=1 vitest run … --no-file-parallelism`） | **58/58 全绿**（schema 3 / reviews-state / review-routes / reviewer-subscriptions 5 / matrix 4 / review.int） |
| `KB_IT=1 vitest run apps/worker/test/full-loop.int.spec.ts` | **13/13 全绿** |
| `KB_IT=1 pnpm test:int`（两轮） | 453 用例：11 failed / 440 passed / 2 skipped——失败集与基线**逐例同集**（history-diff×4、review-files×3、review-comments×1、migrate-ai-qa-mcp down×1、migrate-commit-notify down+幂等×2），失败集零扩大、本 change 相关 7 文件全不在失败清单 |
| `git log --oneline ebbd4f0..HEAD` | 31 commits 序列与计划逐条吻合（均含 task 后缀与 Co-Authored-By） |
| `comet guard multi-reviewer-consensus build --apply` | ALL CHECKS PASSED（含 api/worker/mcp/web/kb-core 全包构建）→ phase=verify |

## 代码审查（review_mode=standard）

- 任务级审查：11/11 全部 APPROVED（链条与全部 Ruling 见 SDD ledger `.superpowers/sdd/2026-09-24-multi-reviewer-consensus/progress.md`）。
- 最终 whole-branch 轻量审查（fable，ebbd4f0..b5d3a39 全量 diff）：**APPROVED，0 Critical / 0 Important / 4 Minor**；报告 `.superpowers/sdd/2026-09-24-multi-reviewer-consensus/final-review-report.md`。四条 Minor 全部裁定接受（见下延后清单），无一构成阻断。

## 延后清单（接受偏差与跟进项，均有记录理由）

1. **写侧评审人 id 校验跟进 change（合并项）**：① PATCH `defaultReviewerIds` 无用户存在性校验（dto.ts:117 仅类型检查）——幽灵 id 经 review.processor.ts:145 落入 assignee_ids 后共识下该评审永不可 approved（终审 M-1；触发面仅 REST 手输，web picker 免疫；escalate 可达 admin、移除幽灵后新评审自愈）；② PUT review-routes 写侧重复指派 id 拒绝/去重（2.1 审查 IMPORTANT Ruling 延后，读侧 Set 计数已消除卡死）；③ rowKey 去重对 [7]→[7,7] 的 diff 盲区（2.1 MINOR-2，同根）。建议合并为一个「写侧校验收口」跟进 change：名单面对齐路由面 requireUsers + 两面 ArrayUnique。
2. **存量空 assignee 评审无定稿出口**（终审 #4）：kb 库 11 条 pending 全部空 assignee——新语义下空名单永不终态 + admin 无定稿权（用户确认设计），仅剩 DB 手术；escalate 一次性可达 admin。dev 数据无实际影响；后续 change 候选：零 assignee 评审的受限 admin 逃生口。
3. **订阅同步并发窗口（平台债）**：① 两面并发保存各取独立快照——最坏「已离两面者订阅多留到下次保存」（过度保留自愈，无误删可能，fix-union INFO-1）；② 用户自订阅与保存并发窄窗口 link 误标 owns=true → 移出并集时误删自建订阅（终审 M-3，方向相反；自愈=重新订阅）。候选修法：删除时二次校验或订阅行加来源列。
4. **平台既有债（非本 change 引入）**：根 vitest.config.ts 无 hookTimeout（重收尾 IT 间歇 10s 超时）；IT 基线 11 例（history-diff 202×4、diff-202×4、迁移栈×3）。
5. **cosmetic 顺带**：`review-comments.service.spec.ts:54` 测试名仍含「原序」字样（断言体正确）；未登录访客 reason 文案不分「未登录/不在名单」（brief 逐字指定）；路由 el-select 远程搜索后 #uid 退化裸 id（表面）。

## 最终评估

无 CRITICAL、无 WARNING 级阻断项；全部检查 PASS。**Ready for archive。**
