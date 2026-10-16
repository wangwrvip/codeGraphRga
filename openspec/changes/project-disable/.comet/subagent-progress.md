# Subagent-Driven 执行进度（project-disable · build）

- change: project-disable · workflow: full（classic）· phase: build
- plan: docs/superpowers/plans/2026-10-16-project-disable.md（base-ref fdcec3a）
- design doc: docs/superpowers/specs/2026-10-16-project-disable-design.md
- 隔离分支: feature/20261016/project-disable（isolation: branch）
- build_mode: subagent-driven-development · subagent_dispatch: confirmed · tdd_mode: tdd · review_mode: standard
- 本地 SDD 台账（git-ignored）: .superpowers/sdd/2026-10-16-project-disable/progress.md
- 简报/报告目录: .superpowers/sdd/2026-10-16-project-disable/（task-<N>-brief.md / task-<N>-report.md）
- 预检扫描: 任务对 22 行 + 逐任务自检 19 行，裁决 R1–R6（详见台账 §C）

## 任务进度

| # | 任务 | 状态 | commit | 备注 |
|---|---|---|---|---|
| 1.1 | 迁移 `1760000000013` + 两处注册 | 完成 | de11303 | 每任务 reviewer 通过（Spec ✅ / Approved；0 Critical、0 Important，3 Minor 均非缺陷）|
| 1.2 | `ProjectEntity.disabledAt` | 完成 | 741f76c | 非风险任务（单文件列映射）：控制侧复核 diff 通过，无每任务 reviewer |
| 1.3 | `ProjectViewDto.disabledAt` + api 视图收口 | 完成 | f64ad7e | 非风险任务：控制侧复核 diff（+5 / 3 文件）；TDD 走 toProjectView 探针 |
| 1.4 | kb-core：AuditKind / ProjectRow / ProjectMeta | 完成 | aeb2686 | 每任务 reviewer **Approved**（Spec ✅；0 Critical、0 Important、2 Minor 均非缺陷，R12 记接受理由）|
| 2.1 | `UpdateProjectDto` 停用字段 | 完成 | b77b92e | 非风险任务：控制侧复核 diff（+16 / 1 文件；独立重跑 `@kb/api` build exit 0），无每任务 reviewer |
| 2.2 | `ProjectsService`：分级 / 幂等 SET / 审计 | 完成 | b44af54 + 658ecfa | 每任务 reviewer **Approved**（Spec ✅；0 Critical、1 Important plan-mandated、4 Minor；R15/R16 记接受理由）|
| 2.3 | `sync.controller` 三触发 409 闸门 | 完成 | d4c4136 | 每任务 reviewer **Approved**（Spec ✅；0 Critical、1 Important＝计划文案缺陷、3 Minor；R22/R23 记裁决）|
| 2.4 | D9 读时回源 + api 集成测试 | 完成 | 221caea | 非风险任务：控制侧复核 diff（+153/−3，5 文件；生产改动仅 1 个合取项 `!row.disabled_at` + R22 注释更正）；独立重跑三支 int spec 36/36；R33 简报第 5 处缺陷（Date 裸 toBe 恒假）已修；R34 `history-diff.int.spec.ts` 既有失败 4/5（已回退 base 独立复现证明非本分支引入）|
| 3.1 | 调度侧过滤停用行 | 完成 | 2564c0f | 非风险任务：控制侧复核 diff（+32/−2，2 文件；生产改动＝`IsNull` import + 两处 `where`）；独立重跑 spec 30/30；R20 修正版（`watch-scan` + 正向钉子）与 R32 第三条用例（`queries[0].where.disabledAt.type==="isNull"`）均落地；报告两顾虑按 R38 记入 Verify 残留 |
| 3.2 | `runProjectWatch` 轮次入口闸门 | 完成 | 4de6008 | 每任务 reviewer **Approved-with-minors**（Spec ✅；0 Critical、0 Important、4 Minor；R40 记裁决；判别力缺口一档折入 3.4）|
| 3.3 | 评审超时静默 | 完成 | 9944140 | 每任务 reviewer **Approved**（Spec ✅ / 质量 ✅；0 Critical、0 Important、4 Minor（2 新观测 + 2 既有接受项）；R43 终局：五条顾虑全接受，R37 空洞按「3.3 不加强」转 Verify 残留）|
| 3.4 | worker 测试收口 | 完成 | 430f622 | 每任务 reviewer **PASS-with-minors**（Spec ✅ / 质量 PASS-with-minors；0 Critical、0 Important、3 Minor 均非缺陷，接受理由记入勾选 commit body 与台账 §AF）；reviewer 自设突变 C（闸门移到 `createQueryRunner` 与 `connect` 之间）**只红** 1b 断言 ⇒ 独立证成 R40 断言的判别力；R49 单位修正（列单位是**秒**）复核通过；控制侧独立重跑 `pnpm test:unit` = 115 文件/1205 用例 EXIT=0 |
| 4.1 | 列表页标注与折叠 | 完成 | 9eb1b08 | 每任务 reviewer **PASS-with-minors**（Spec ✅ / 质量 PASS-with-minors；0 Critical、0 Important、5 Minor 均非缺陷，接受理由记入勾选 commit body 与台账 §AJ）；reviewer 独立复核：独立重跑 `pnpm --filter @kb/web build` exit 0、**故意红恰 1 条且正是** `project-entry-wiring.spec.ts:24`（`:100` 属 4.2 的破坏面，此刻仍绿）、六契约 count=1 且反断言成立、两处偏离以**仓外 `mktemp -d` 隔离 tsc** 复现取证；**R53** 记判据缺口（`toContain('toggleDisabled')` 因定义存在而恒真 ⇒ 「折叠不可展开」无人把守，已补 3 条断言 + 引用计数 5）|
| 4.2 | 详情页停用段 + PATCH helper | 完成 | 37bb62c | 每任务 reviewer **PASS-with-minors**（Spec ✅ / 质量 PASS-with-minors；0 Critical、1 Important、3 Minor）。Important 1 = `project-entry-wiring.spec.ts:100` 的反向断言是「转绿即致错」陷阱（M4 实证）⇒ 归口 4.3 改动二，须「替换」为正向「恰好一处 + 就该处」，不得删除（R58）；Minor 1 ⇒ 4.3 改计数断言 = 2（R59）；Minor 2/3 已由 4.3 新 spec 覆盖（brief :120 / :124-125）；接受理由记入勾选 commit body 与台账 §AM。reviewer 独立取证：M1/M2 均 exit 0 ⇒ 构建门零判别力、M3 正对照 exit 2 证明门是活的、两文件 sha256 突变前后逐字节一致；控制侧独立复核同哈希、`git diff --stat` 恒空 |
| 4.3 | QA 文案 + 接线 spec | 完成 | a1a74c1 + f18c228 | 每任务评审 1 Important（I-1）+ 1 Minor（M-1）；修复轮 f18c228 补齐（3 条 int 用例含负例，删恒真断言），范围化 re-review PASS（0/0/2）；R66–R68 记接受理由 |
| 5.1 / 5.2 | 文档落点 | 完成 | 31db911 + 1431a58 + 39f04f2 | 每任务 reviewer PASS（Spec ✅ / 质量 PASS-with-minors；0 Critical、1 Important、4 Minor）。Important 1 = runbook 迭代名自相矛盾（`:113`/`:179` 仍写「本轮 ai-review-batching」，与已改的 `:126`/`:191` 冲突）⇒ 修正轮 39f04f2 三处逐字替换 + `:141` 旧镜像具名消歧（R69/R71）；范围化 re-review **PASS**（两 finding 均 ADDRESSED、无新破坏、无第四处改动）；R72 记 trailer 裁决（Fable 5.1 形态，无需 amend）。4 Minor 均非缺陷，接受理由见台账 §AS/§AT；R73/R74 两处既有可读性残留转终审输入 |
| 5.3 | 全量验证 | 完成 | 66ab984 | 控制侧执行（非派发）。单测 116 文件/1219 用例 EXIT=0（3.4 基线 115/1205）；`pnpm build`+`@kb/web build` EXIT=0/0；集成 8 文件/20 条失败，**回退 fdcec3a 复跑同 8 文件、同计数、同 20 条标题**（`5.3-int-compare.txt` 机器判定 IDENTICAL）⇒ 零新增失败；失败文件与本 change 62 文件 diff 交集为空；本 change 自带 4 支 int spec 全绿；既有失败集处置见 R76（转 Verify 残留 + 候选独立 tweak）|
| 5.4 | 端到端走查 | 未开始 | — | 见裁决 R4 |

## 裁决摘要（详见台账 §C）

- R1: 2.3 的 409 断言由 2.3 自己在 `apps/api/test/sync-trigger.int.spec.ts` 写（TDD），2.4 追加其余用例与 D9 用例。
- R2: 3.1 按计划同时过滤 `reconcileAll` 与 `reconcileProject`（tasks.md 只写前者）。
- R3: 4.3 新接线 spec 平铺为 `apps/web/src/views/project-list-wiring.spec.ts`（计划写的 `__tests__/` 目录不存在）。
- R4: 5.4 端到端走查作为 build 收尾执行；真机人工走查移交 Verify 阶段报告。
- R5: 纯接线断言用一次突变校验代替 RED；4.3 的 QA notice 通路照常 TDD（真 RED）。
- R6: 本计划任务标题是层级编号（Task 1.1），改用 `.superpowers/sdd/2026-10-16-project-disable/scripts/task-brief-dotted.sh` 抽取简报（上游 `scripts/task-brief` 会把 1.1–1.4 合并进同一份）。
