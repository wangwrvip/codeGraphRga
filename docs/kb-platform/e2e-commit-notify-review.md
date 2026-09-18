# E2E：提交监听 → 影响面 → 通知 → 评审 → AI 初审 全闭环（svn-commit-notify-review · tasks.md 6.2）

- 日期：2026-09-19（UTC 2026-09-18 20:0x – 21:0x）
- BASE：`5773f02`；工作分支：`feature/20260918/svn-commit-notify-review`
- 拓扑：dev（api :3100 / worker / web :5173 / pg 5433 / redis 6379），服务为本机既有进程，未重启
- 被测对象：`surveillance / fgv100`（DB id=3，真实只读工作副本，`last_synced_rev=4156`）
- 方式：**方式 A（只读闭环）** —— REST API 驱动 + DB / Redis / 队列 / 日志证据。
  **浏览器点击与渲染类步骤未机器验证**（本机无 playwright/puppeteer/chromium），详见「已知限制」。

## 执行方式（用户裁定）

设计 §10 把本任务标为未决：真实 FGV100 提交会**永久写入共享分支历史且无法撤销**，需用户覆写 `products/` 只读规则。
协调者已就此提交用户裁决，**用户选择方式 A（只读闭环）**。

因此本次 E2E 的硬约束：

- **未向 FGV100 或任何共享 SVN 仓库写入任何东西**（无 `commit`/`add`/`delete`/`mkdir`/`propset`）。
- 对 `products/surveillance/fgv100` 的写操作**只有平台自身 `SvnClient.update` 发出的 `svn update`**。
  另有一次**只读**的 `svn diff -r 4154:4155 <URL> --non-interactive`（由本人在 shell 直接执行，
  用于「忠实复现生产提示词」实验）。它是纯读操作，不写工作副本、不写仓库，且平台的影响面计算本身就执行同一命令。
- 闭环里的「新提交」**不是构造的假提交**：改用 **回拨 dev 库 `projects.last_synced_rev` + 打真实 hook**
  的方式，让平台把**真实的 r4155 / r4156 / r4152** 当作新提交重新走一遍全链路
  （真实 `svn log`、真实 `svn diff`、真实 codegraph 索引、真实 LLM 端点）。

**收尾复核（证明共享仓库未被写入）**——任务结束时分支的最后一次变更仍是 r4156（作者日期 2026-08-31）：

```
$ svn info products/surveillance/fgv100
URL: https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple
Revision: 4160                                        ← 仓库全局 revision，与基线一致（未变）
Last Changed Author: wangwenrong260601
Last Changed Rev: 4156                                ← 分支末次变更，未变
Last Changed Date: 2026-08-31 10:10:46 +0800 (Mon, 31 Aug 2026)
```

## 基线

- 服务：api / worker / web / pg / redis 全部在跑；`API_URL=http://127.0.0.1:3100 pnpm smoke` → `PASS`
  （api 健康、pg/redis up、worker 已连 `bull:svn-sync`）。
- 队列消费者在线（`bull:<q>:meta` 存在）：svn-watch / commit-impact / commit-notify / commit-review / ai-review / review-timeout 共 6 条。
- 调度器已建（`bull:svn-watch:repeat:*`）：
  - `watch:3` → name=`project-watch`、data=`{"projectId":3}`、every=60000、attempts=3、backoff=exponential/5000
  - `watch-scan` → name=`wake-scan`、every=10000（hook 唤醒的扫描 tick）
- dev 库：`projects` 2 行（id=3 fgv100、id=4 kb-broken），`commits` 76 条，`max(revision)=4156`；
  `reviews`/`review_comments`/`review_routes`/`subscriptions`/`notifications` 均为空表（仅 2 条历史 alert）。
- `.codegraph/codegraph.db` 153 MB，`index_state=complete`，索引 3043 个文件；
  **mtime = 2026-09-17 02:41 UTC**（本轮全程未重建，见「stepIndex 缺口观察」）。

## 步骤与证据

### 0. 调查并处置 `status='syncing'`（协调者标记的两点之一）

**现象**：进入本任务时 `projects` 两行都是 `status='syncing'`、`last_synced_rev=4156`，且每个 watch 轮次都只产出一条

```
{"skip": "already-syncing", "phase": "skip"}
```

**不是「正在同步」，是卡住的状态**。证据链：

```
$ psql … -c "SELECT project_id,kind,status,count(*),max(created_at) FROM sync_events GROUP BY 1,2,3"
  3 | index | info   | 490 | 2026-09-18 16:00:05.858554+00
  3 | svn   | info   | 982 | 2026-09-18 16:01:05.416053+00   ← 最后一次真正跑 svn
  3 | watch | info   | 243 | 2026-09-18 20:03:05.371278+00   ← 此后 4 小时全是 skip

$ psql … -c "SELECT id,kind,status,created_at,left(detail,120) FROM sync_events WHERE project_id=3 ORDER BY id DESC LIMIT 5"
  3927 | svn  | ok   | 2026-09-18 16:01:05.57627+00  | {"op": "update", "workdir": ".../products/surveillance/fgv100"}
  3926 | svn  | info | 2026-09-18 16:01:05.416053+00 | {"mode": "auto", "jobId": "watch:3", "phase": "start"}
  3924 | svn  | info | 2026-09-18 16:00:05.931857+00 | {"head": 4156, "phase": "done"}       ← 上一轮的收尾
  …此后每个整分都是 watch/info skip=already-syncing
```

**成因（worker 日志实证）**：`nest start --watch` 在 **12:01:05 AM CST（= 16:01:05 UTC）** 检测到文件变更并重启了进程，
而当时正有一轮 watch 跑在 `svn update` 成功（`12:01:05.5xx`）与收尾之间：

```
$ grep -n "12:01:05 AM" /tmp/kb-worker.log
5375:[12:01:05 AM] File change detected. Starting incremental compilation...
5377:[12:01:05 AM] Found 0 errors. Watching for file changes.
5381:[Nest] 1688395  - 09/19/2026, 12:01:06 AM  LOG [NestFactory] Starting Nest application...   ← 进程被换掉
```

进程被杀时 `projects.status` 已由 `SvnSyncProcessor` 置为 `'syncing'`，而 `WatchProcessor.runProjectWatch` 的守卫是：

```ts
// watch.processor.ts:131
if (project.status === 'syncing') { await writeAudit(… 'watch','info',{phase:'skip',skip:'already-syncing'}); return emptyRound(); }
```

**该守卫没有「过期接管」**：标志由一个已死进程留下的，任何后续轮次（含 BullMQ 的 stalled 重试）都会命中同一个守卫而永久跳过。
项目 `id=4 kb-broken` 至今仍卡在同一状态（本次未处置它）。

**处置（走平台自身入口，不是手工 SQL）**：

```
$ curl -sS -b cookie -X POST http://127.0.0.1:3100/admin/projects/3/sync
{"jobId":"project:3:sync"}

$ psql … -c "SELECT id,status,last_synced_rev,index_status FROM projects WHERE id=3"   （12s 后）
 id | status | last_synced_rev | index_status
  3 | ready  |            4156 | ready

$ psql … （该次同步的审计）
 4446 | svn   | info | 20:11:42 | {"head": 4156, "phase": "done"}
 4445 | index | info | 20:11:42 | {"op": "skip-healthy"}
 4444 | svn   | ok   | 20:11:41 | {"op": "update", "workdir": ".../products/surveillance/fgv100"}
 4443 | svn   | info | 20:11:41 | {"mode": "auto", "jobId": "project:3:sync", "phase": "start"}
```

即：**平台的手动同步端点可以恢复该状态**（它不经过 watch 守卫），但**自动路径全部不可恢复**。见「缺陷 D1」。

### 1. E2E 配置（dev 库 `kb` 写入，非共享仓库）

`UpdateProjectDto` 目前**没有**项目级监听/评审配置字段（项目级配置 API 属 T22，尚未交付），
故配置直接写 dev 库。**精确 SQL**：

```sql
UPDATE projects SET
  auto_review = true, ai_review_enabled = true, ai_engine = 'llm-rag',
  review_timeout_hours = 24, default_reviewer_ids = NULL,
  hook_token_enc = '<AES-256-GCM enc>', hook_token_iv = '<iv>', hook_token_tag = '<tag>',
  hook_token_masked = 't21-***2026'
WHERE id = 3;
INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES (4, 3, '');
INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES (3, 'sip_shareMeory/**', '{4}', 10);
```

- hook token 明文 `t21-e2e-hook-token-2026`，用 `@kb/shared` 的 `createCredentialCipher(KB_MASTER_KEY)` 加密，
  返回三元组已 roundtrip 验证（`roundtripOk: true`）。
- `default_reviewer_ids = NULL` + 只配一条路由，是**刻意**的：这样「命中路由」与「未命中 → 回落默认（也是空）」
  两种分支都能从 `assignee_ids` 上区分出来（见步骤 5）。
- `user_notify_prefs` / `notification_channels` **保持空**，用于验证「未配置渠道 → 站内信兜底」。

### 2. hook webhook 端点（真实调用）

```
$ curl -o /dev/null -w "%{http_code}" -X POST -H 'X-KB-Hook-Token: wrong-token'   …/hooks/svn/3   → 404
$ curl -o /dev/null -w "%{http_code}" -X POST                                     …/hooks/svn/3   → 404
$ curl -o /dev/null -w "%{http_code}" -X POST -H 'X-KB-Hook-Token: wrong-token'   …/hooks/svn/999 → 404
$ curl -sS -w " HTTP %{http_code}" -X POST -H 'X-KB-Hook-Token: t21-e2e-hook-token-2026' …/hooks/svn/3
{"ok":true} HTTP 202

$ docker compose … exec -T redis redis-cli -n 0 get kb:hook:wake:3   → 1
$ docker compose … exec -T redis redis-cli -n 0 ttl kb:hook:wake:3   → 3600
```

三种失败（错 token / 缺 token / 项目不存在）返回**同一个** 404 与同一条消息，不泄露项目存在性——与设计一致。

### 3. 唤醒链路：hook → 唤醒键 → wake-scan → project-watch

```
$ docker compose … exec -T redis redis-cli -n 0 exists kb:hook:wake:3     → 0        （20s 后被消费）
$ grep -n "唤醒扫描" /tmp/kb-worker.log
8361:[watch] 唤醒扫描：入队 1 个项目（发现 1 个唤醒键）
```

随后 `sync_events` 出现一轮 `jobId=watch:3` 的真实同步（`phase:start` → `svn ok update` → `index skip-healthy` → `head:4156, phase:done`）。
此时游标已在 4156，故批次为空（`after <= before` 时**不写 watch 审计**，属预期）。

### 4. 真实批次：游标回拨 + 真实 hook → impact

```
$ psql … -c "UPDATE projects SET last_synced_rev=4154 WHERE id=3"      -- dev 库写入，模拟「有 2 条新提交到达」
$ curl -X POST -H 'X-KB-Hook-Token: …' …/hooks/svn/3                   → {"ok":true} HTTP 202

$ psql … （watch 批次审计）
 4470 | watch  | ok | 2026-09-18 20:15:05.785457+00 | {"after": 4156, "phase": "batch", "batchId": "3-4156", "revisions": 2}
$ psql … -c "SELECT id,status,last_synced_rev FROM projects WHERE id=3"
  3 | ready | 4156          ← 游标推进 4154 → 4156（真实 svn log 的结果）

$ psql … （下游投递审计）
 4472 | notify | ok | 20:15:22 | {"jobId": "notify:3:3-4156", "phase": "enqueue", "batchId": "3-4156", "revisions": 2}
 4473 | review | ok | 20:15:22 | {"jobId": "review:3:3-4156", "phase": "enqueue", "batchId": "3-4156", "revisions": 2}
```

### 5. 影响面：`commits.impact` 落库（真实 codegraph 计算）

```
$ psql … -c "SELECT revision, impact->>'level', jsonb_array_length(impact->'files') FROM commits WHERE project_id=3 AND revision IN (4152,4155,4156)"
 revision | level  | nfiles
     4152 | file   |      1
     4155 | symbol |      9        ← 行区间命中符号 → symbol 级
     4156 | file   |      1        ← app_config 未命中符号（且无 hunk）→ 文件级降级
```

`GET /projects/3/commits/4155/impact` 返回同一份数据（`level:"symbol"`、`files[].callers[]` 带 `/browse/...` 定位链接）。

**质量抽查（对着真实 `codegraph impact` 核）**：

```
$ codegraph impact --json -p products/surveillance/fgv100 -d 2 -- liveDataTransferThread
{"symbol":"liveDataTransferThread","depth":2,"nodeCount":2,"edgeCount":0,
 "affected":[{"name":"liveDataTransferThread","kind":"function","filePath":"sip_new/code/Datatransferforsip/dataInterface.cpp","startLine":113},
             {"name":"liveDataTransferThread","kind":"function","filePath":"sip_shareMeory/code/Datatransferforsip/dataInterface.cpp","startLine":108}]}
```

平台落库的 `callers` 里**保留了 `sip_shareMeory/…:108`（即被查符号自身）**，却丢掉了 `sip_new/…:113`。
逐字比对：

```
$ psql … 取出 commits.impact(4155) 中 dataInterface.cpp 的 callers
  含 liveDataTransferThread 的 caller: [{'name':'liveDataTransferThread',
      'path':'sip_shareMeory/code/Datatransferforsip/dataInterface.cpp','line':108,'kind':'function'}]
callers 总数 617；按 kind：{'file':223,'import':245,'struct':4,'function':137,'method':1,'class':2,'variable':5}
其中「自己出现在自己的 callers 里」（自指）: 35
```

即：**617 条「调用方」里只有 149 条（24%）是真代码符号，76% 是 `file`/`import` 节点**；
另有 **35 条自指**。见「缺陷 D3」、「观察 O2」。

### 6. 通知：站内信落库 + 未配置渠道 → 兜底（设计口径实测成立）

```
$ psql … -c "SELECT id,user_id,project_id,title,level,link FROM notifications ORDER BY id"
 3 | 4 | 3 | 指派评审：FGV100 视频监控 r4155    | info | /reviews/1
 4 | 4 | 3 | 【FGV100 视频监控】2 个新提交      | info | /reviews?projectId=3
 5 | 4 | 3 | AI 初审失败：FGV100 视频监控 r4155 | alert| /reviews/1

$ psql … （notify 审计）
 4474 | notify | ok | {"phase":"direct","quiet":false,"pushed":0,"subscribers":1,"fallbackInbox":1}
 4475 | notify | ok | {"revs":2,"quiet":false,"pushed":0,"batchId":"3-4156","subscribers":1,"fallbackInbox":1}
```

`subscribers=1 / pushed=0 / fallbackInbox=1` 正是「用户未配任何渠道地址 → 站内信兜底」的实测口径
（设计 §7：站内信永远写入）。通知正文含聚合 markdown（revision 列表 + 影响面链接 + 评审页链接）。

### 7. 评审：自动建评审 + 路由

```
$ psql … -c "SELECT id,revision,status,assignee_ids,default_reviewer_ids,ai_state,ai_engine FROM reviews"
 id | revision |  status  | assignee_ids | ai_state    | ai_engine
  1 |     4155 | approved | {4}          | unavailable | llm-rag        ← 命中路由 sip_shareMeory/** → [4]
  2 |     4156 | rejected | {}           | done        | llm-rag        ← 未命中路由，回落 default(NULL) → []
  3 |     4152 | pending  | {}           | done        | claude-headless
```

两条分支都实测到了：**命中路由**（4155 的文件在 `sip_shareMeory/` 下）与**未命中回落**（4156 的 `app_config` 在项目根）。
`review-timeout` 的两个 delayed job 按评审各自建出：

```
$ redis-cli -n 0 keys 'bull:review-timeout:*' | grep -E 'remind|escalate'
bull:review-timeout:review-timeout:1:remind   /  :1:escalate
bull:review-timeout:review-timeout:2:remind   /  :2:escalate
bull:review-timeout:review-timeout:3:remind   /  :3:escalate
bull:review-timeout:review-timeout:758:remind /  :758:escalate   ← T20 遗留
```

`GET /reviews?projectId=3`、`GET /reviews/1`、`GET /reviews/1/diff`、`GET /notifications` 均正常返回（见「已知限制」的
「`changedFiles` 仍是仓库根锚定」一条）。

### 8. 评审闭环：行级评论 + 流转 + 结果回流（两条分支都验）

```
$ curl -X POST …/reviews/1/comments -d '{"path":"sip_shareMeory/code/Datatransferforsip/dataInterface.cpp","line":42,"body":"T21 E2E：…"}'
{"id":4,"path":"sip_shareMeory/code/Datatransferforsip/dataInterface.cpp","line":42,"authorId":4,"authorName":"admin","source":"human","engine":null}

$ curl -X POST …/reviews/1/transition -d '{"to":"reviewing"}'   → status:"reviewing"
$ curl -X POST …/reviews/1/transition -d '{"to":"approved","comment":"T21 E2E：影响面与 AI 意见已看过，通过。"}'
  → status:"approved", decidedBy:4, decidedAt:"2026-09-18T20:18:59.016Z"
```

**分支一：提交人映射不到平台用户**（`commits.author = wangwenrong260601`，当时 `users` 里只有 `admin`）：

```
$ psql … -c "SELECT id,user_id,title FROM notifications WHERE id>5"
 6 | 4 | 评审结果未能通知到提交人：评审通过：FGV100 视频监控 r4155

$ psql … （审计）  4497 | review | info | {"author": "wangwenrong260601", "reason": "author-unmapped"}
```

**分支二：提交人可映射**（dev 库插入用户 `wangwenrong260601`，口令哈希复刻 `admin`，id=5）。再流转评审 2：

```
$ curl -X POST …/reviews/2/transition -d '{"to":"rejected",…}'  → status:"rejected"
$ psql … -c "SELECT id,user_id,title FROM notifications WHERE id>5"
 7 | 5 | 评审驳回：FGV100 视频监控 r4156          ← 定向投递到了提交人本人（user 5）
$ psql … （notify 审计） 4508 | notify | ok | {"phase":"direct","quiet":false,"pushed":0,"subscribers":1,"fallbackInbox":1}
```

**终态后超时任务被移除**（真实 Redis 证据）：

```
删除前： bull:review-timeout:review-timeout:1:remind / :1:escalate 存在
删除后： 只剩 :2（当时未终态）、:3（当时未终态）、:758（T20 遗留）
```

### 9. AI 初审（两种引擎各一次）

**9a. `llm-rag`（默认引擎）** —— 评审 2（r4156）成功：

```
$ psql … -c "SELECT id,review_id,source,engine,path,line,left(body,60) FROM review_comments WHERE review_id=2"
 1 | 2 | ai | llm-rag | app_config | 21 | [warn] 新增模块名 `sip_shareMeory` 中的 `Meory` 疑似拼写错误…
 2 | 2 | ai | llm-rag | app_config | 21 | [error] 将 `sip_new` 替换为 `sip_shareMeory` 属于模块重命名/替换…
 3 | 2 | ai | llm-rag | app_config | 21 | [info] 直接移除 `sip_new` 而非追加，可能影响仍依赖 `sip_new` 的其他模块…
```

评审 1（r4155，9 文件）**失败并降级**（可复现）：

```
 1 | 4155 | ai_state=unavailable | ai_engine=llm-rag
     ai_error = "AI 初审失败（已重试 1 次）：LLM 未产出 content（reasoning 可能占满预算）"
 审计 4481 | ai | error | {"engine":"llm-rag","reason":"ai-review-failed",…,"reviewId":1}
 告警 notifications 5 / 9： "AI 初审失败：FGV100 视频监控 r4155" (level=alert)
```

复现性：再次投递 `ai-review{reviewId:1}`（项目引擎设回 `llm-rag`）→ 同一错误、逐字相同 → **确定性失败，非抖动**。

**9b. `claude-headless`（可选引擎，CLI 可用）** —— 评审 3（r4152）成功，用时约 165s：

```
 3 | 4152 | status=pending | ai_state=done | ai_engine=claude-headless | ai_error=null

 7 | 3 | ai | claude-headless | onvif-t-110/onviftest.c | 516 | [warn] 循环顶部的过滤字段由 VideoEncoderConfiguration 改成
       VideoSourceConfiguration，但同一个循环内部（537、544 行）仍以 VideoEncoderConfiguration 为准…
 8 | 3 | ai | claude-headless | onvif-t-110/onviftest.c | 516 | [warn] 输出 uri 的编号是「按位置」而不是按 profile token 传递的：
       下游 libipc/onvifInterFace.c 的 getStreamUri() 固定把 uri0 当主码流…
 9 | 3 | ai | claude-headless | onvif-t-110/onvif-t-110/onviftest.c | 528 | [info] （既有缺陷，非本次引入…）GetRtspUri 失败时不会执行 Profiles++…
```

意见内容具体、指向真实文件与行号（`libipc/onvifInterFace.c`、`ipchandle.cpp:250/265`），质量明显高于 llm-rag 那一轮。

**9c. AI 无状态变更权（硬断言）**：三笔评审的 `status` 从未被 AI 触碰——
评审 1 `ai_state=unavailable` 而 `status=approved`（人工）；评审 2 `ai_state=done` 而 `status=rejected`（人工）；
评审 3 `ai_state=done` 而 `status=pending`（无人流转）。**成立。**

### 10. 两种引擎在同一真实提交上为何都失败/成功——受控实验

评审 3 之所以能跑 claude-headless，是因为 r4152 的提示词极小；换到 r4155（9 文件）时 claude-headless 直接 `spawn E2BIG`。
为把因果钉住，做了两组受控实验（直接打真实 LLM 端点，不经过平台代码）：

**实验一：忠实复现生产提示词**（真实 `svn diff -r 4154:4155` + 真实 `commits.impact` + 同一 SYSTEM_PROMPT 与模板）：

```
prompt 字符数 = 300870 | 文件数 9
HTTP 200 | choices=1 | reasoning=11952 | content= "" | finish= length
```

对照组（同一提示词，仅把影响面截到 2000 字符）：

```
对照组B 影响面截到 2000 字符: chars=6199 reasoning=10638 content_len=0 finish=length   ← 仍然失败
```

即**「影响面段落太大」不是根因**。继续分离：

```
C 空 diff + 空影响面            : chars=162   reasoning=484   content_len=2   finish=stop     ✅
D 真 diff(4096) + 空影响面      : chars=4198  reasoning=6907  content_len=0   finish=length   ❌
E 小 diff(600) + 小影响面(2000) : chars=2742  reasoning=6077  content_len=476 finish=stop     ✅
```

另外把同一段内容重复到 30 万 / 60 万 / 120 万字符（纯文本、无真实代码）时**全部成功**（`reasoning` 仅 963–1580 字符，`content="[]"`）。

**结论**：驱动因素是**真实 C/C++ diff** —— 推理模型在真实 FGV100 代码上花掉约 6,000–12,000 字符的 reasoning，
把 `max_tokens=3200`（= 输出预算 800 × `LLM_BUDGET_MULTIPLIER` 4）吃满，`finish_reason='length'` 时 `content` 为空，
适配层随即抛「LLM 未产出 content」。**不是提示词体积**。见「缺陷 D5」。

**实验二：`spawn E2BIG` 的定量证据**

```
$ node -e "…formatImpact(commits.impact(4155))…"
r4155: formatImpact = 296680 字符; 估算 prompt ≈ 301076 字符
r4152: formatImpact = 51 字符;     估算 prompt ≈ 4447 字符
Linux 单条 argv 上限 MAX_ARG_STRLEN = 131072 字节
```

`claude-headless.reviewer.ts:104` 把整段 prompt 作为**单条 argv** 传给 CLI（`['-p', prompt, '--output-format','json','--mcp-config',…]`），
296 KB 远超 131072 字节的单参数上限 → 内核直接 `E2BIG`，两次尝试都一样。见「缺陷 D4」。

## 本轮发现的缺陷

| # | 缺陷 | 归属 | 证据 | 是否本 change 引入 |
|---|---|---|---|---|
| **D1** | `projects.status='syncing'` **无过期接管**：进程在同步中途死亡（重启/崩溃/部署）后，`runProjectWatch` 的 `already-syncing` 守卫使该项目**永久不再同步**，且 BullMQ 的 stalled 重试也命中同一守卫 | `apps/worker/src/watch/watch.processor.ts:131`（T5） | 步骤 0：`already-syncing` 跳过共 **251 条**（2026-09-18 16:02:05 → 20:11:05 UTC，约 4 小时 9 分）；`kb-broken`(id=4) 至今仍卡死 | 是（T5 设计缺口；`status` 字段本身来自 change 2） |
| **D2** | `batchId = \`${projectId}-${after}\`` 使 **impact/notify/review 三处 jobId** 在「游标回拨后重新处理到同一 `after`」时撞车。BullMQ 对已存在的 jobId **静默 no-op** ⇒ 整批不计算、不通知、不建评审，**没有任何审计或报错** | `watch.processor.ts:261`（T5）+ `dto.ts` 的 `impactJobId/notifyJobId/reviewJobId` | 见下方专节 | 是（T5/T6/T10/T13） |
| **D3** | `CodegraphQueryClient.impact` 的自环剔除只比 **name**（`refs[0]?.name === symbol ? refs.slice(1) : refs`）。当 `affected[0]` 是**同名不同文件**的节点（FGV100 的 `sip_new` → `sip_shareMeory` 改名恰好造成这种数据）时，**误丢首项、把真正的自身节点留成「调用方」** | `packages/codegraph-client/src/query-client.ts:64`（T6，commit `3fa3eb6`） | 步骤 5：`liveDataTransferThread` 的 CLI 输出首项是 `sip_new/…:113`；落库的 callers 里是被查符号自身 `sip_shareMeory/…:108`；r4155 共 **35 条自指** | 是 |
| **D4** | `claude-headless` 把整段 prompt 作为**单条 argv** 传 CLI，而 prompt 无上界（影响面段落无预算，仅 diff 有 4096 字符预算）⇒ 大提交必然 `spawn E2BIG` | `apps/worker/src/ai/claude-headless.reviewer.ts:104`（T18，`fab3dd6`）+ `apps/worker/src/ai/budget.ts:93 formatImpact`（T17，`72568fd`） | 步骤 10 实验二：r4155 提示词 300,870 字符 > `MAX_ARG_STRLEN` 131072；r4152 仅 4,447 字符故成功 | 是 |
| **D5** | `llm-rag` 的输出预算（`OUTPUT_BUDGET_TOKENS=800` × 4 = **3200 max_tokens**）对真实 FGV100 提交偏小：推理模型在真实 C/C++ diff 上 reasoning 约 6,000–12,000 字符即吃满预算，`finish_reason='length'` → `content` 为空 → `ai_state='unavailable'` | `apps/worker/src/ai/llm-rag.reviewer.ts:6`（T17，`72568fd`） | 步骤 10 实验一：忠实复现 `reasoning=11952 / content="" / finish=length`；对照 C/E 成功、D 失败 | 是 |
| **D6** | `claude-headless` **没有锚点校验**（`anchor()` 只在 `llm-rag` 里）。模型给的 `path`/`line` 原样落库 ⇒ 出现不存在的路径 `onvif-t-110/onvif-t-110/onviftest.c`（重复前缀），该评论在评审页无法与 diff 关联 | `apps/worker/src/ai/claude-headless.reviewer.ts`（T18） | 步骤 9b 评论 id=9 | 是 |

### D2 专节（本项最隐蔽，且是我自己踩到的）

第二次触发批次（`revisions: 3` = [4152,4155,4156]）时，`watch` 审计正常写出：

```
 4518 | watch | ok | {"after":4156,"phase":"batch","batchId":"3-4156","revisions":3}
```

但下游**完全没有发生**。Redis 证据：

```
$ redis-cli -n 0 hgetall 'bull:commit-impact:impact:3:3-4156'
timestamp  1789762505784            ← 2026-09-18T20:15:05.784Z（第一次批次）
finishedOn 1789762522410
data       {"projectId":3,"revisions":[4155,4156],"batchId":"3-4156"}   ← 只有 2 条！
$ redis-cli -n 0 zrange bull:commit-impact:completed 0 -1
impact:3:3-4156  1789762522410
```

`removeOnComplete:{age:86400,count:200}` 使第一次的 job 仍在，`queue.add` 用同一个 jobId 被**静默忽略**。
当时 `commits.impact(4152)` 为 NULL、`notifications` 无第三批聚合行、`reviews` 无 4152 行 —— 三处一致地「什么都没发生」。
清理三个 completed job 后重放同一批次，三处立刻全部正常产出（评审 3 就是这一步来的），**反证成立**。

## 观察（非新缺陷，记录实测口径）

- **O1 `stepIndex` 缺口 —— 机制成立，真实后果无法判定**
  - **机制成立**：`mode='auto'` 下 `stepIndex` 命中 `codegraph.status(workdir).ok` 即 `skip-healthy` 返回，**永不调用 `init`/`indexAll`**。
    实测（截至本任务结束）：

    ```
    $ psql … -c "SELECT status, detail->>'op', count(*) FROM sync_events WHERE project_id=3 AND kind='index' GROUP BY 1,2"
     status |      op      | count
     info   | skip-healthy |   539        ← 539 条全部是 skip-healthy，真正的重建记录 0 条
    ```

    即自 watch 启用（2026-09-17 04:58 UTC）以来，**一次索引重建都没有发生过**。
  - **真实后果无法判定**：索引库 mtime = **2026-09-17 02:41 UTC**；而 FGV100 分支最后一笔提交是 **r4156（作者日期 2026-08-31）**，
    即**索引建立之后该分支没有任何新提交**，因此「新增文件永远不进索引」这一后果在本轮观察窗口内**没有被触发**。
    要在真实环境触发它，必须真的产生一笔新增文件的提交——那正是方式 A 禁止的动作。故记为**无法判定**，不作「成立」结论。
  - 旁证（不等于上述缺口）：工作副本里索引覆盖语言（`.c/.cpp/.h/.xml/.js/.ts`）的文件共 7750 个，索引内 3043 个，
    **4708 个不在索引内而索引内文件全部在磁盘上**；这来自 codegraph 索引器自身的发现范围（`index_files_discovered=3045`），
    不是本平台的失效。它解释了两件事：影响面质量依赖索引覆盖；以及「未命中符号 → 文件级降级」会常见（r4156 就是 `level='file'`）。
- **O2 「调用方」里 76% 是 `file`/`import` 节点**：r4155 的 617 条 callers 中 `file` 223、`import` 245，真正的 `function/method/class/struct/variable` 只有 149。
  `formatImpact`（AI 提示词）会按名称滤掉自指，但 `commits.impact` 原样落库 ⇒ 评审页 `ImpactPanel` 与通知的影响面摘要会看到这些噪声。
  （T20 已记「影响面把 `kind='import'` 节点当改动符号」；本轮实测补充：**callers 侧同样如此，且量级更大**。）
- **O3 `GET /reviews/:id` 的 `changedFiles` 仍是仓库根锚定**（`/trunk/NVR_APP/branches/projectMixmultiple/...`），
  与 T20 记账一致（读侧归一只做在 notify/review 的**匹配**上，api 展示面未改）。
- **O4 「AI 初审失败」的 `ai_error` 文案会把「上游返回体没有 `choices`」与「reasoning 吃满预算」折叠成同一句**
  （`packages/llm-client/src/client.ts:184` 只看 `content` 是否为空）。本轮实验恰好证明 r4155 属于后者（`finish_reason='length'`），
  但排障时该文案不能区分两类原因，建议后续细分。

## dev 库 / dev Redis 的写入清单（非共享仓库）

**dev 库 `kb`**：

| 对象 | 写入 |
|---|---|
| `projects(id=3)` | `auto_review=true`、`ai_review_enabled=true`、`ai_engine`（在 `llm-rag`/`claude-headless` 间来回切过，现值 `llm-rag`）、`review_timeout_hours=24`、`default_reviewer_ids=NULL`、`hook_token_enc/iv/tag`（新值）、`hook_token_masked='t21-***2026'` |
| `projects(id=3).last_synced_rev` | 回拨到 4154 / 4151（各一次，用于造批次）；由平台同步自行推进回 4156 |
| `projects(id=3).status` | 由卡死的 `syncing` → `ready`（经平台 `POST /admin/projects/3/sync`，非手工 SQL） |
| `projects(id=4)` | **未改动**（仍为 `syncing`） |
| `subscriptions` | 新增 1 行：`(user_id=4, project_id=3, path_pattern='')` |
| `review_routes` | 新增 1 行：`(project_id=3, pattern='sip_shareMeory/**', reviewer_ids={4}, priority=10)` |
| `users` | 新增 1 行：`(id=5, username='wangwenrong260601', role='user', password_hash` 复刻 admin`)` |
| `reviews` / `review_comments` / `notifications` | 平台运行产生（3 / 9 / 9 行），非手工插入 |

**dev Redis**：删除 `bull:commit-{impact,notify,review}` 中 jobId 为 `*:3:3-4156` 的 completed job
（用于解除 D2 的静默去重，见 D2 专节）。未做其它键写入。

**共享 SVN**：**零写入**。对 `products/surveillance/fgv100` 的写操作只有平台 `SvnClient.update` 发出的 `svn update`。

## 已知限制

1. **浏览器 UI 未机器验证**：本机无 playwright/puppeteer/chromium。`curl http://127.0.0.1:5173/{,reviews,reviews/1,notifications,subscriptions}` 全部 200 + `<div id="app">`，
   但如 `e2e-search-browse.md` 已写明的那样，**这条证据只能证明 vite dev 的 SPA fallback 生效，证明不了前端路由匹配或渲染正确**。
   评审页的接线由 `review-detail-wiring.spec.ts` 的源码断言把守，不是本次实测结论。
2. **没有真实提交**（方式 A 的固有限制）：闭环里的「新提交」是**真实的 r4152/4155/4156**，但由「回拨游标 + 真实 hook」触发，
   而非等待一笔真正的新提交到达。因此**未验证**：hook 由 svn post-commit 钩子真实触发、以及真实提交下 `svn log` 增量区间的行为。
   这部分由 T20 的 `svnadmin` 临时仓库集成测试覆盖。
3. **`claude-headless` 不能作为验收依据**（设计 §10 已列）：本轮它在大提交上确定性 `E2BIG`（D4）、且无锚点校验（D6）。
   它在 r4152 上的成功说明「链路通」，但不说明「对真实 FGV100 提交可用」。
4. **`llm-rag` 对真实 FGV100 提交的可用性存疑**（D5）：默认预算下 9 文件提交确定性失败。r4156（1 文件）成功、r4152 未用 llm-rag 测过，
   样本量不足以给出「多大提交会失败」的阈值，只给出「r4155 这个量级会失败」。
5. **AI 意见质量未做人工正确性判定**：本轮只核对了「意见指向的文件/行号是否真实存在」（存在），
   未逐条判断意见是否**正确**——那是人工评审的职责，不是自动化能给的结论。
6. **`kb-broken`(id=4) 仍处 `status='syncing'`**（D1 未处置它），它会持续每 tick 写一条 skip 审计。
7. **`GET /reviews/:id` 的 diff 依赖 svn 可达**：本轮 svn 全程可达，未实测 503 降级路径（T20 已覆盖）。

## 结论

**闭环成立（在方式 A 的范围内）**：真实 hook → 唤醒键 → wake-scan → project-watch → 真实 svn 同步与游标推进 →
真实 `svn diff` + codegraph 影响面 → 站内信兜底通知 → 按路由自动建评审（含回落分支）→ 超时任务 →
llm-rag 与 claude-headless 各真实跑通一轮 → 行级评论 → 流转 → 结果回流（含「提交人未映射」兜底与「映射成功定向投递」两条分支）。
**AI 无状态变更权**在三种组合下都成立。

同时，本轮在真实环境里查出 **6 条缺陷（D1–D6）**，其中：

- **D1/D2 是可用性级别的静默失效**（D1 让项目永久停止同步；D2 让整批 impact/notify/review 悄无声息地不发生），二者都在
  **本 change 的验收范围内**，建议优先裁决。
- **D4/D5 说明两种 AI 引擎在真实 FGV100 提交上都不可靠**：一个 `E2BIG`、一个输出预算不足。
  这解释了为什么「AI 初审」在本轮的 3 笔评审里只有 2 笔产出意见。
- **D3 让影响面把「被改的符号自己」当成调用方**（r4155 有 35 条），直接影响通知与评审页的可读性。

`tasks.md` 6.2 的勾选依据：闭环与两引擎均已实测（含受控实验），缺陷已如实上报，**由协调者验收后勾选**（本任务不勾选）。
