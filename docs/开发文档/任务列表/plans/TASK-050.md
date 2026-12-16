# TASK-050 修复评审链路确定性缺陷（OPT-03/04/05/06/07/09/11）

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-050 |
| 档位 | tweak |
| 状态 | 已完成 |
| 模块 | api/web/worker |
| 创建日期 | 2026-12-16 |
| 来源 | `任务列表/res/TASK-048/评审优化建议.md` 建议落地顺序第 1 步（确定性缺陷组） |

## 目标

一次修完 TASK-048 清单中标记为确定性缺陷的 7 项：

| 项 | 内容 |
| --- | --- |
| OPT-03 | 表态弹窗附带的整体评论提交后立即刷新评论列表（当前只刷新详情） |
| OPT-04 | 首次打开 `ai_state=pending` 的评审详情页也启动有界轮询，AI 完成后自动更新 |
| OPT-05 | AI 重跑/初审处于 `unavailable`（或 `pending`）且已有旧 AI 意见时，页面显示状态提示，不被旧意见掩盖 |
| OPT-06 | `GET /reviews/:id` 的 `changedFiles` 按项目 `svn_url` 归一为项目相对，手工评论表单与 diff/定位同一坐标系 |
| OPT-07 | `claude-headless` 复用 `llm-rag` 的行号/路径锚点校验（抽公共纯函数），更新文档 §7.5 |
| OPT-09 | 详情页评论、影响面、当前用户信息加载失败不再静默吞成空态/无权限，显示错误与重试 |
| OPT-11 | `POST /reviews/:id/ai-review` 重跑前检查项目 `ai_review_enabled`，关闭时返回 400（前端回显服务端原因） |

## 范围

- `apps/web/src/views/ReviewDetailView.vue`（及必要 wiring spec）：OPT-03/04/05/09/11 前端侧。
- `apps/api/src/reviews/review-comments.service.ts` 及测试：OPT-06。
- `apps/api/src/reviews/reviews.service.ts` 及测试：OPT-11。
- `apps/worker/src/ai/llm-rag.reviewer.ts`、`claude-headless.reviewer.ts`、新增锚点校验纯函数与测试：OPT-07。
- 同步 `docs/kb-platform/{review-workflow-guide,software-manual,ai-engine-setup}.md` 与 `architecture.md` 中过期表述。
- 不包含：其余 P1/P2/P3 优化项；不改数据库结构与迁移；不改 TASK-049 已实现的折叠/采纳交互。

## 验收

- [x] OPT-03：`doVote` 成功后刷新评论（wiring 断言）；表态携带的 comment 立即出现在「评审建议」。
- [x] OPT-04：初始 `aiState === 'pending'` 启动有界轮询（wiring 断言）；离开 pending 或卸载即停。
- [x] OPT-05：已有 AI 意见且 `unavailable`/`pending` 时显示状态提示（wiring 断言）。
- [x] OPT-06：`detail()` 将仓库根锚定 `changed_files` 归一为项目相对（单测含真实形态）；原有 `changedFiles` 用例更新。
- [x] OPT-07：锚点校验纯函数单测；`claude-headless` 越界/非变更文件行号退化为整体意见且有日志；`llm-rag` 行为不变。
- [x] OPT-09：评论/影响面/me 加载失败分别有错误态与重试入口（wiring 断言）。
- [x] OPT-11：项目关闭 AI 初审时 `rerunAi` 返回 400「项目未开启 AI 初审」且不重置状态/不入队（单测）。
- [x] `pnpm test:unit` 全量通过；`pnpm --filter @kb/web build` 通过；`pnpm --filter @kb/api build` / `pnpm --filter @kb/worker build`（涉及 TS）通过；`python3 tools/doc_kit/doc_lint.py` 通过。
