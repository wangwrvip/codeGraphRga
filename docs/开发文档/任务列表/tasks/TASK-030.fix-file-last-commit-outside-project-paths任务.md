# TASK-030 Proposal

> 本页是历史归档的登记页；完整原文见 `../res/TASK-030/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-030 |
| 日期 | 2026-10-22 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-10-22-fix-file-last-commit-outside-project-paths` |
| 证据 | `任务列表/res/TASK-030/` |

## 概要

`browse-file-last-commit` 上线后，fg100 项目目录里大量条目显示 `—`（无最后提交信息）， 而同样这些文件在 history 页能查到版本号。两者口径不一致，用户看到的是「同一份代码， history 说有版本、目录列表说没有」。

## 范围

- `resolveProjectPath` 的项目边界判定增加**祖先前缀回退**：raw path 不在项目前缀下时，
- 回填覆盖新项目与旧部署：回填审计记录 `criteriaVersion` 与 `knownPathsAvailable`，
- 存量修复口径：`DELETE FROM file_last_commits` → 重启 worker 自动全量重扫
- 目录列表「最后提交」列**对齐修正**（用户反馈「左右参差」）：项目详情与代码浏览共用

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
