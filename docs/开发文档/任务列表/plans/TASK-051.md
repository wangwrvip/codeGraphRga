# TASK-051 AI 评审「采纳」与「评论」合并为单一采纳编辑框

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-051 |
| 档位 | tweak |
| 状态 | 已完成 |
| 模块 | web |
| 创建日期 | 2026-12-16 |
| 来源 | 用户需求：每条 AI 评审意见的「采纳」「评论」两个入口合并为一个 |

## 目标

把 AI 意见上的「采纳」「评论」两个操作合成一个「采纳」入口：点击后打开合并编辑框，
上方用只读框引用本条 AI 原文且不可修改，下方输入采纳评论内容（可选）；提交后生成一条
人工评审评论，正文包含 AI 来源前缀、引用原文与用户采纳评论。

## 范围

- `apps/web/src/components/ReviewCommentList.vue`：移除独立「评论」按钮与回复编辑框，
  实现只读引用框 + 采纳评论输入框与 `.ai-quote` 样式，忽略时同步关闭编辑框。
- `apps/web/src/views/review-view-model.ts`：`adoptedCommentBody` 支持第三参采纳评论，
  按「来源前缀 + AI 原文 + 空行后的采纳评论」拼接；超长时优先裁剪 AI 原文、保留评论。
- `apps/web/src/views/review-detail-wiring.spec.ts`、`apps/web/src/views/review-view-model.spec.ts`：
  更新接线断言与正文拼接/截断单测。
- 同步 `docs/kb-platform/{review-workflow-guide,user-guide,software-manual}.md` 的交互说明。
- 不包含：服务端接口与数据库结构变更；既有已采纳评论的兼容判定不变。

## 验收

- [x] 每条 AI 意见仅保留「采纳 / 忽略」，「评论」按钮与 `replyEditor` 已移除。
- [x] 点「采纳」显示只读引用的 AI 原文框（不可修改）与采纳评论输入框（可选）。
- [x] 提交生成人工评论：`采纳自 AI（引擎）：` + AI 原文 + 非空时空行后的采纳评论；「已采纳」前缀判定保持成立。
- [x] AI 原文超长时只裁剪原文，保留用户的采纳评论；整体正文不超过 4000 字符。
- [x] 分享只读模式继续隐藏采纳/忽略及编辑框；评审详情页接线与模型单测通过。
- [x] `pnpm --filter @kb/web build` 与 `python3 tools/doc_kit/doc_lint.py` 通过。
