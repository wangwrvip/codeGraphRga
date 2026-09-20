# Verification Report: svn-commit-notify-review

> 生成时间：2026-09-20 | 阶段：Comet Classic / verify（full 模式） | 语言：zh-CN
> 验证人：协调者（完整性维、证据复核、决策处置）+ verify 子代理（正确性、一致性两维，逐条 `file:line`）
> 详细底稿：`docs/superpowers/reports/2026-09-19-svn-commit-notify-review-verify-draft.md`（136 行，含 8 需求 × 15 场景的逐条映射表）

## Summary

| 维度 | 状态 |
|---|---|
| **Completeness** | `tasks.md` **20/20 完成、0 未完成**；三个 delta spec 共 **8 需求 / 15 场景**全部有实现与用例（2 个场景部分覆盖，见 W-1/W-3） |
| **Correctness** | **8/8 需求有生产路径落点**（含曾出事的接缝：调度对账、aiQueue、ImpactPanel 接线）；**15/15 场景有用例**；核心验收场景逐条有**通过的真实执行证据** |
| **Coherence** | 遵循 Design Doc 关键决策（降级矩阵/权限矩阵/静默语义/AI 边界/凭据语义/游标唯一事实源/jobId 3 段契约/站内信永远写入）**无实质偏离**；**4 处措辞级偏差已按选项 A 记入 Design Doc §11** |

## 执行证据（全部为本会话真实运行，非转述）

| 命令 | 结果 | 执行者 |
|---|---|---|
| `pnpm -r build` | **8 包全 Done**，EXIT=0 | 协调者（build 收口时） |
| `npx vitest run`（全量单测） | **72 files / 742 tests passed**，0 failed | 协调者 |
| `KB_IT=1 vitest run apps/worker/test/full-loop.int.spec.ts --no-file-parallelism` | **13/13 passed**（27.9s，含真实 llm-rag 调用 9.4s） | verify 子代理（本轮补跑） |
| `KB_IT=1 vitest run int.spec --no-file-parallelism`（全套集成） | **27 files / 274 tests passed / 0 failed**；1 file（2 tests）skipped | verify 子代理（本轮补跑） |
| `ops/Dockerfile.web` 干净上下文构建 | **EXIT=0**（旧版实测 EXIT=2） | 最终修复轮定向复查（docker 实跑 ×3） |

`full-loop.int.spec.ts` 单文件覆盖场景 2/3/4/5/6/7/8/9/10/12/14/15 + 13(部分)——核心验收面**绿了，不是纸面承诺**。

## CRITICAL

**无。**（无构建失败、无测试失败、无安全问题、核心验收场景全部有通过证据。）

## WARNING 与处置

| # | 内容 | 处置 |
|---|---|---|
| W-1 | 「点击 diff 中某行 → 输入评论」入口不存在（退化为「文件下拉 + 行号输入」表单 + 锚点按钮；不改 `DiffViewer` 无法实现字面 WHEN） | **接受为已知限制**。理由：行级锚定评论功能本身是通的（写/落库/他人可见均有用例）；替代入口已交付（N-6）；原因与现状已写进 `tasks.md` 6.3 ②、`ReviewCommentList.vue:42-48` 注释、**Design Doc §11.3**。影响范围：仅交互形态，不影响功能可达性。若需字面达成须另立任务允许改 `DiffViewer`。 |
| W-2 | delta spec 写「置信标注」，实现是 `severity`（无 confidence 字段） | **已按选项 A 处理**：Design Doc **§11.2** 记录收窄理由（severity 单轴已承担表达，双轴会引入可冲突的排序依据）。归档同步 main spec 时措辞对齐为「严重度标注」。 |
| W-3 | spec「立即唤醒」实为一个唤醒 tick（默认 10s）的时延上界 | **已按选项 A 处理**：Design Doc **§11.4** 记录（与 §1.3 一致，非静默偏离）。 |
| W-4 | `claude-headless`「以 codegraph MCP 自主检索后产出」只到装配层，无端到端验证 | **记为已知限制，进归档结论**（本行即为该记录）。设计 §10 与 tasks.md 5.2 均自认「仅冒烟、不作验收依据」——口径自洽；**归档结论不得写成「headless 链路已验证」**。 |

## SUGGESTION（11 条，带账合并；完整清单见底稿 §SUGGESTION）

择要：S-1 api 侧 `ReviewCommentsService.addAi` 生产零调用方（worker 直写是设计所限；两条正文拼装分处两包会静默漂移）；S-2 `config → 装配面` 一跳无断言（同类第二次）；S-7 写侧 `changed_files` 未归一 + 历史回填（根治另立任务）；S-8 `reviews.ai_engine` 语义被改写；S-9 **tasks.md 5.1 记账 ⑥ 已被 T19 关闭而条目未更新**（实测 `context-provider.ts:79,111-117` 已写审计且 drift/failed 分开计数——**该记账不应再被当成仍存在的缺口**）；S-10 两个真实端点冒烟的门判据不同源（`llm-smoke` 在 `pnpm test:int` 下被静默跳过）。

## Spec 漂移

共 5 处核对：**D-1（`getImpactRadius`/`affected` → `codegraph impact`）**原已在 Design Doc §2.1 有据，现汇总入 §11.1；**D-2（置信 → severity）**、**D-3（同 D-2）**已记入 §11.2；**D-4、D-5 判定为非漂移**。关联文档可定位性已核（Design Doc / plan / E2E / 手册三件套均存在且 front-matter 一致）。

## 代码审查说明（review_mode: standard 的去重）

build 阶段已按 `review_mode: standard` 完成**最终整分支代码审查**（正确性/安全/边界，产出 6 条新发现 N-1~N-6 并全部修复、定向复查确认 5/6 ADDRESSED + N-4 残留已如实记账）。verify 阶段不再重复审查同一 diff，聚焦「实现是否符合 spec/tasks」——即本报告的正确性/一致性两维，已由 verify 子代理逐条完成。

## 结论

**验证通过。** 8/8 需求、15/15 场景（2 个部分覆盖已裁决/记录）、4 处措辞偏差已按选项 A 落入 Design Doc §11、0 CRITICAL、4 WARNING 全部处置（1 接受 + 2 记录 + 1 进归档结论）。**分支可交归档**；归档时注意：W-4（headless 无端到端验证）与 S-9（记账已关闭）须进归档结论，main spec 同步时对齐 §11 列出的 4 处措辞。
