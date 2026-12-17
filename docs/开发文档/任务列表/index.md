# 任务列表

| 属性 | 值 |
| --- | --- |
| 当前版本 | 0.1.0 |
| 更新日期 | 2026-12-17 |

## 命名与证据目录

- 任务编号全局递增，格式为 `TASK-<三位序号>`，例如 `TASK-001`。
- `记忆/进度记忆.md` 是任务总账：当前任务、计划与已完成记录都写在那里。
- 本文件只做导航：登记编号、标题、关联需求 / 设计 / 用例 / 审核与状态，不复制任务内容。
- 任务证据放在 `docs/开发文档/任务列表/res/TASK-<三位序号>/`。
- 复杂任务可选建计划文档 `plans/TASK-<三位序号>.md`，只放计划与决策，默认不建。
- 2026-12-14 从 `openspec/changes/archive`（35 条）与 `docs/comet/archive`（10 条）导入 45 条历史任务，按日期升序编号；`docs/superpowers` 的 specs/plans/reports 只登记在 `res/superpowers索引.md`，不单独建任务。

## 任务导航

新增任务时在总表补一行；三种视图保持链接一致。

| 编号 | 标题 | 需求 | 设计 | 用例 | 审核 | 模块 | 状态 | 档位 | 文档 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TASK-001 | setup-product-kb-import-fgv100 | — | — | — | — | worker/db | 已完成 | full | [详情](tasks/TASK-001.setup-product-kb-import-fgv100任务.md) |
| TASK-004 | svn-commit-notify-review | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-004.svn-commit-notify-review任务.md) |
| TASK-005 | ai-qa-and-mcp | — | — | — | — | worker/api | 已完成 | full | [详情](tasks/TASK-005.ai-qa-and-mcp任务.md) |
| TASK-006 | admin-user-management | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-006.admin-user-management任务.md) |
| TASK-007 | group-project-access | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-007.group-project-access任务.md) |
| TASK-008 | project-admin-delegation Proposal | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-008.project-admin-delegation任务.md) |
| TASK-009 | web-project-entry-404 | — | — | — | — | web | 已完成 | full | [详情](tasks/TASK-009.web-project-entry-404任务.md) |
| TASK-010 | 评审人多票共识与评审人设置 | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-010.multi-reviewer-consensus任务.md) |
| TASK-011 | 添加 .dockerignore（服务器部署前置） | — | — | — | — | ops | 已完成 | full | [详情](tasks/TASK-011.add-dockerignore任务.md) |
| TASK-012 | proposal：ai-review-unavailable-fix | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-012.ai-review-unavailable-fix任务.md) |
| TASK-013 | proposal: review-list-created-order | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-013.review-list-created-order任务.md) |
| TASK-014 | proposal: svn-weak-mtls-compat | — | — | — | — | worker/svn-client | 已完成 | full | [详情](tasks/TASK-014.svn-weak-mtls-compat任务.md) |
| TASK-015 | ai-output-budget-env | — | — | — | — | worker/api | 已完成 | full | [详情](tasks/TASK-015.ai-output-budget-env任务.md) |
| TASK-016 | review-config-ui | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-016.review-config-ui任务.md) |
| TASK-017 | review-result-email-report | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-017.review-result-email-report任务.md) |
| TASK-018 | web-ui-refresh 提案 | — | — | — | — | web | 已完成 | full | [详情](tasks/TASK-018.web-ui-refresh任务.md) |
| TASK-019 | claude-headless-container | — | — | — | — | — | 已完成 | full | [详情](tasks/TASK-019.claude-headless-container任务.md) |
| TASK-020 | platform-logging 提案 | — | — | — | — | ops/api | 已完成 | full | [详情](tasks/TASK-020.platform-logging任务.md) |
| TASK-021 | ai-review-batching | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-021.ai-review-batching任务.md) |
| TASK-022 | browse-file-head-call | — | — | — | — | web | 已完成 | full | [详情](tasks/TASK-022.browse-file-head-call任务.md) |
| TASK-023 | hide-im-subscription-inputs | — | — | — | — | — | 已完成 | full | [详情](tasks/TASK-023.hide-im-subscription-inputs任务.md) |
| TASK-024 | sync-docs-to-system 提案 | — | — | — | — | docs | 已完成 | full | [详情](tasks/TASK-024.sync-docs-to-system任务.md) |
| TASK-025 | project-disable Proposal | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-025.project-disable任务.md) |
| TASK-026 | 文件头面包屑补上项目根段（tweak） | — | — | — | — | web | 已完成 | full | [详情](tasks/TASK-026.browse-crumb-project-link任务.md) |
| TASK-027 | 浏览页右侧内容被 file-head 遮挡（hotfix） | — | — | — | — | web | 已完成 | full | [详情](tasks/TASK-027.browse-scroll-header-occlusion任务.md) |
| TASK-028 | code-browse-navigation | — | — | — | — | web | 已完成 | full | [详情](tasks/TASK-028.code-browse-navigation任务.md) |
| TASK-029 | Proposal | — | — | — | — | web | 已完成 | full | [详情](tasks/TASK-029.browse-file-last-commit任务.md) |
| TASK-030 | Proposal | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-030.fix-file-last-commit-outside-project-paths任务.md) |
| TASK-031 | customization-ledger | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-031.customization-ledger任务.md) |
| TASK-032 | customization-entry | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-032.customization-entry任务.md) |
| TASK-033 | Proposal | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-033.customization-doc-upload任务.md) |
| TASK-034 | customization-select-fields | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-034.customization-select-fields任务.md) |
| TASK-035 | 定制台账管理员可以在页面上**直接选择一个本地文件夹**，一次完成「建档 + 挂文档」：文… | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-035.customization-doc-batch-zip-upload任务.md) |
| TASK-036 | 上传反馈与分批提交 | — | — | — | — | api/web | 已完成 | full | [详情](tasks/TASK-036.customization-upload-progress-feedback任务.md) |
| TASK-037 | 变更文件面板的 diff 中，行内评审建议默认收起，只在有建议的行下方显示一条提示 | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-037.review-detail-collapse-inline-comments任务.md) |
| TASK-038 | 评审详情页不再重复展示同一批评论：行级评论正文只在「评审建议」或「AI 意见」区出现一次 | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-038.review-detail-dedupe-line-comments任务.md) |
| TASK-039 | 变更文件面板的 diff 中，带评审建议的行下方直接展示对应评论（作者 + 时间 + 正文… | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-039.review-detail-inline-comments任务.md) |
| TASK-040 | 评审详情页的 AI 意见与评审建议中，带 `path#line` 锚点的条目提供「定位」入… | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-040.review-detail-locate-comment任务.md) |
| TASK-041 | 移除评审详情页已失去作用的「逐行评论」锚点索引和顶部锚点输入框 | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-041.review-detail-remove-anchor-index任务.md) |
| TASK-042 | 评审详情页完成 2026-11-13《代码评审系统修改建议》中的 5 项改造，使评审人看完… | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-042.review-detail-ux-improvements任务.md) |
| TASK-043 | 评审人可以把一条评审转派给「系统上可访问该项目」的其他用户，由被转派人完成评审 | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-043.review-delegation任务.md) |
| TASK-044 | 管理员在通知中心看到「评审报告邮件未发出」的兜底通知时，可以直接点「重发」把同一封邮件按原… | — | — | — | — | worker/api | 已完成 | full | [详情](tasks/TASK-044.notification-resend-email任务.md) |
| TASK-045 | 评审终止后发给 SVN 提交人的结果邮件，其「查看详情」链接自带一个只对这条评审有效的 t… | — | — | — | — | api/web/worker | 已完成 | full | [详情](tasks/TASK-045.review-share-token任务.md) |
| TASK-046 | 评审结果仅在驳回时通知版本提交者 | REQ-001 | — | — | — | api/worker | 已完成 | full | — |
| TASK-047 | 构建并打包 Docker 镜像与部署包 | — | — | — | — | ops | 已完成 | full | — |
| TASK-048 | 评审全链路检查与优化建议 | — | — | — | — | api/web/worker | 已完成 | tweak | [计划](plans/TASK-048.md) |
| TASK-049 | 评审详情页 AI 意见折叠与采纳即评论（OPT-01/02） | — | — | — | — | web | 已完成 | tweak | [计划](plans/TASK-049.md) |
| TASK-050 | 修复评审链路确定性缺陷（OPT-03/04/05/06/07/09/11） | — | — | — | — | api/web/worker | 已完成 | tweak | [计划](plans/TASK-050.md) |
| TASK-051 | AI 评审「采纳」与「评论」合并为单一采纳编辑框 | — | — | — | — | web | 已完成 | tweak | [计划](plans/TASK-051.md) |
| TASK-052 | 变更文件 diff 行内 AI 意见补齐「采纳」入口 | — | — | — | — | web | 已完成 | tweak | [计划](plans/TASK-052.md) |
| TASK-053 | 每日凌晨 2 点同步 codegraph 索引（watch 解耦、无变更跳过、超时 4h 可配、不打断在途） | — | — | — | — | worker/shared/ops | 已完成 | tweak | [计划](plans/TASK-053.md) |
| TASK-054 | 修复全量重建索引超时与超时后僵尸锁残留（重建超时 4h 可配、错误带输出尾部、worker init 收僵尸） | — | — | — | — | worker/codegraph-client/shared/ops | 已完成 | tweak | [计划](plans/TASK-054.md) |

## 归档

- [2026](归档/2026.md)
