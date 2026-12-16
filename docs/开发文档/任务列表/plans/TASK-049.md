# TASK-049 评审详情页 AI 意见折叠与采纳即评论（OPT-01/02）

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-049 |
| 档位 | tweak |
| 状态 | 已完成 |
| 模块 | web |
| 创建日期 | 2026-12-16 |
| 来源 | `任务列表/res/TASK-048/评审优化建议.md` OPT-01、OPT-02 |

## 目标

落地 TASK-048 优化清单的第一、第二项（用户痛点）：

1. **OPT-01**：评审详情页 AI 意见区默认折叠为摘要条，人工「评审建议」紧随其后，不用再滚过很长 AI 意见；保留「AI 生成仅供参考」警示与设计上 AI 区在前的顺序。
2. **OPT-02**：点「采纳」打开预填 `采纳自 AI（引擎）：\n<原文>` 的编辑框，可直接提交或补充/修改后提交；每条 AI 意见增加「评论」按钮（发人工评论到同一锚点/整体评论）；「已采纳」改为前缀判定，补充/修改正文后仍识别为已采纳（按用户确认，不加数据库列）。

## 范围

- `apps/web/src/components/ReviewCommentList.vue`：AI 区折叠/摘要/展开收起；AI 意见的采纳编辑框、评论编辑框；采纳/评论按钮接线。
- `apps/web/src/views/ReviewDetailView.vue`：`adoptAi(c, body)` 改为接收自定义正文并返回成功与否；`submitAtTarget` 支持整体评论；移除旧的 `@adopt` 事件接线。
- `apps/web/src/views/review-view-model.ts`：`adoptedCommentPrefix` / `isAiCommentAdopted` 前缀判定；`aiSeveritySummary` 摘要统计。
- 对应单测与源码接线断言（`review-view-model.spec.ts`、`review-detail-wiring.spec.ts`、`review-share-wiring.spec.ts` 视需要）。
- 同步 `docs/kb-platform/review-workflow-guide.md` / `user-guide.md` / `software-manual.md` 相关行为描述。
- 不包含：TASK-048 清单里的其他优化项（OPT-03 及以后）；不改 API/数据库/worker；不改分享只读边界（readonly 下仍隐藏所有写入口）。

## 验收

- [x] `review-view-model.spec.ts` 覆盖：前缀判定（含补充正文后仍已采纳、不同锚点/前缀不符为未采纳）、严重度摘要计数。
- [x] `review-detail-wiring.spec.ts` 覆盖：AI 区折叠/展开接线、采纳编辑框与「评论」按钮存在且 readonly 下隐藏。
- [x] `review-share-wiring.spec.ts` 仍通过（分享只读不出现采纳/评论/忽略等写入口）。
- [x] `pnpm --filter @kb/web build`（含 `vue-tsc --noEmit`）通过；相关单元测试通过。
- [x] `python3 tools/doc_kit/doc_lint.py` 通过。
