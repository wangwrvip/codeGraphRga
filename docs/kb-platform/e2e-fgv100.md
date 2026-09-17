# E2E：FGV100 接管式导入闭环（web-kb-platform-foundation · tasks.md 5.1）

- 日期：2026-09-17
- 拓扑：dev（api :3100 / worker / web :5173 / pg+redis compose）
- 方式：REST API 驱动 + DB/日志/文件系统证据（浏览器 UI 为同一 REST 的前端呈现，T16 已 build 验证）

## 基线

- `pnpm smoke` → PASS（api 健康、pg/redis up、worker 已连队列）
- `svn info products/surveillance/fgv100` → Revision: 4160（branch Last Changed Rev = 4156）
- `products/surveillance/fgv100/.codegraph/codegraph.db` mtime = 10:41:28（change 1 建索引时刻），节点 62,483 / 边 137,597

## 闭环步骤与证据

1. **管理员登录**：`POST /auth/login`（admin）→ 200 + httpOnly Set-Cookie（cookie jar）。
2. **建项目（匿名接管）**：`POST /admin/projects` `{productSlug: surveillance, slug: fgv100, svnUrl: https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple}`（凭据留空）→ 201：
   ```json
   {"id":3,"slug":"fgv100","hasCredentials":false,"status":"creating","indexStatus":"pending",
    "workdir":".../products/surveillance/fgv100"}
   ```
3. **触发导入**：`POST /admin/projects/3/import` → `202 {"jobId":"project:3:sync"}`。
4. **worker 行为（接管）**：`svn update`（非 checkout——`.svn` 存在被探测到）；无凭据调用。
5. **完成状态**：`SELECT status/index_status/last_synced_rev` → **ready / ready / 4156**（branch 最后变更版次；4160 为仓库全局 revision）。
6. **sync_events 时间线（与判定标准逐条对应）**：

   | # | kind | status | op / phase | 说明 |
   |---|------|--------|------------|------|
   | 1 | svn | info | phase=start | jobId=project:3:sync |
   | 2 | svn | ok | **op=update** | 接管既有副本，未 checkout |
   | 3 | index | info | **op=skip-healthy** | 健康 .codegraph 跳过重建 |
   | 4 | svn | info | phase=done, head=4156 | 游标推进 |

7. **索引未重建证明**：
   - `codegraph.db` mtime 前后均为 **10:41:28**（change 1 时刻）；节点/边数 62,483/137,597 与基线一致。
   - ⚠️ 字面偏差如实记录：`.codegraph` **目录** mtime 由 12:39:18 → 12:58:07——系 `codegraph status` 只读连接产生的瞬态文件（目录 mtime 对内部文件创建敏感），**非索引重建**（db 未动）。判定标准"未重建"的实质成立。

## 结论

FGV100 接管闭环达成：既有工作副本被 `svn update` 接管、健康索引 `skip-healthy` 复用、状态与游标正确推进、审计完整。delta spec「管理员创建项目」「页面触发导入」两 scenario 的后端语义实测通过。

## 回滚（已执行验证后保留项目行）

如需清理：`DELETE FROM sync_events WHERE project_id=(SELECT id FROM projects WHERE slug='fgv100'); DELETE FROM projects WHERE slug='fgv100';`——工作副本与索引不受影响（仅做了 svn update 维护操作）。
