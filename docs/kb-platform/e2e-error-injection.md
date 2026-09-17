# E2E：错误注入 → 告警 → 重试 → 恢复（web-kb-platform-foundation · tasks.md 5.2）

- 日期：2026-09-17；方式：REST API 驱动 + worker 日志 + DB 证据（失败展示 UI 为 T16 已构建的 errorMsg/时间线呈现）

## 注入失败（不可达地址）

1. `POST /admin/projects` slug=`kb-broken`，svnUrl=`https://127.0.0.1:9/svn/nope` → 201。
2. `POST /admin/projects/4/import` → `202 {"jobId":"project:4:sync"}`。
3. worker 日志（指数退避重试）：
   ```
   第 1 次失败，将重试：svn 命令失败（network，exit=1）：svn: E170013: Unable to connect...
   第 2 次失败，将重试：svn 命令失败（network，exit=1）：svn: E170013: ...
   项目 4 同步最终失败：...
   ```
4. 终态：`status=error`，`error_msg='svn 命令失败（network，exit=1）：svn: E170013: ...'`（页面 alert/列表失败原因列同源）。

## sync_events 证据（project_id=4，完整序列）

```
svn | info  | phase=start                          ← 尝试 1
svn | error | op=checkout kind=network
svn | info  | phase=start                          ← 尝试 2（退避后）
svn | error | op=checkout kind=network
svn | info  | phase=start                          ← 尝试 3
svn | error | op=checkout kind=network
svn | error | phase=final                          ← 重试耗尽终态告警
svn | info  | phase=start                          ← 恢复后的同步
svn | ok    | op=checkout                          ← 换址后全新 checkout
index | ok  | op=build                             ← 全新索引（无健康索引可接管）
svn | info  | phase=done                           ← 游标推进
```

## 恢复（换址 → 同步 → ready）

1. `PATCH /admin/projects/4 {"svnUrl":"https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple"}` → 200。
2. `POST /admin/projects/4/sync` → 202（error 态下重试按钮语义等同此调用，不禁用）。
3. 结果：全新 checkout `products/surveillance/kb-broken/`（3.1G）→ codegraph 索引 build → **ready / ready / 4156**。

## 结论

「失败可见（error_msg + sync_events error/final 行）、可重试（error 态可再触发）、可恢复（换址后 checkout→ready）」闭环全部实证；错误四分类中 network 类正确落入 detail.kind。

## 清理说明

kb-broken 项目行与其 `products/surveillance/kb-broken/` 工作副本为本 change 平台产物（非 change 1 资产），保留作回归参照；如需清理：删除项目行（级联 sync_events/commits）+ `rm -rf products/surveillance/kb-broken`。
