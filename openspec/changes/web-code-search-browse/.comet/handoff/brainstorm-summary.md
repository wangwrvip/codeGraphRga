# Brainstorm Summary

- Change: web-code-search-browse
- Date: 2026-09-17

## 确认的技术方案

- codegraph-client 增加只读查询面（query/callers/callees），对齐 change 1 实测 CLI 子命令，与 CliCodegraphClient 同模式（spawn 每查询）；刻意不做进程内嵌库——免连接管理，保持 CLI 事实源与适配器模式。
- 检索 REST（登录可读）：GET /projects/:id/search?q=&mode=symbol|full、/symbols/:name/callers|callees；结果带统一链接。
- 代码浏览：tree 懒加载（fs）；file 读取安全收口（resolve+startsWith+realpath 复核防穿越/符号链接逃逸；1MB 上限；NUL 嗅探二进制→415）；web 端 el-tree + Shiki 异步高亮 + #L 行滚动。
- SVN 历史：commits 缓存表为列表事实源；滞后判定（max revision < svn info Revision）触发回源补齐；diff 按需 svn diff -c，进程内 LRU（50 条 × TTL 60s）；compare 走 -r a:b；降级=缓存照常 + X-KB-Data-As-Of 数据截止提示。
- web 三页 /search /browse /history + linkify 收口（/browse/<productSlug>/<projectSlug>/<path>#L<n>），change 4/5 复用。
- 大 diff：单文件折叠 + 2000 行截断阈值；工作副本浏览页标 status/index_status 徽标。

## 关键取舍与风险

- CLI spawn 每查询 ~50ms vs 嵌库直查：选 CLI（简单、事实源一致）；后续量大再评估嵌库。
- 中文全文检索 FTS5 弱：集成实测，不达标记已知限制。
- 大 diff 渲染：折叠+截断+展开。

## 测试策略

单测（防穿越三例/二进制嗅探/分页钳位/LRU/链接往返）+ 集成（真实 FGV100 只读浏览、svnadmin 临时仓库 log/diff、缓存滞后回源、不可达降级）+ E2E 记录 docs/kb-platform/e2e-search-browse.md。

## Spec Patch

无。
