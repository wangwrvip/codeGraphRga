## Context

平台基座已提供鉴权、管理端与同步管道（change 2），codegraph-client/svn-client packages 已就绪。本 change 交付用户侧三件套：检索、代码浏览、SVN 历史。平台级架构（NestJS+Vue3+PG+Redis）沿用，不新增基础设施。

## Goals / Non-Goals

**Goals:**
- 三类查询（符号/调用链/全文）+ 代码浏览 + 历史浏览可用
- 统一定位链接格式，为评审页与 AI 问答复用打基础
- 历史浏览在服务器不可达时优雅降级

**Non-Goals:**
- AI 问答、影响面通知、评审（change 4/5）
- blame 注解视图（后续增强）
- 跨项目联合检索（本期按项目过滤即可）

## Decisions

1. **检索走 codegraph 库直查**：api 内通过 codegraph-client 调 searchNodes/getCallers/getCallees + SQLite FTS5 全文；不包 CLI 子进程（避免解析开销与格式耦合）。同一进程内只读连接，WAL 下与 worker 写入互不阻塞。
2. **代码浏览直读工作副本**：文件内容按需从磁盘读（流式+大小上限 1MB，与索引的文件大小默认一致），语法高亮前端做（Shiki，VS Code 级高亮且支持 C/汇编等）；路径规范化+前缀校验防穿越。
3. **commits 缓存表为列表事实源，svn log 为回源**：列表查询先查表（含 revision/author/date/message/changed_files 摘要），缺口或滞后时回源补齐；diff 永远按需实时取（体积大不宜全量缓存），带 LRU 式短 TTL 内存缓存。
4. **定位链接统一格式**：`/browse/<project-slug>/<path>#L<line>`；检索结果、调用链、后续 AI 回答与评审评论一律产出该格式，一次定义处处复用。
5. **前端结构**：Vue Router 三路由（search / browse / history），browse 支持目录树懒加载（大仓库首屏不拉全树）。

## Risks / Trade-offs

- [大仓库目录树渲染卡顿] → 懒加载 + 关键字过滤；必要时服务端聚合目录统计。
- [diff 大提交（千行级）渲染压力] → 分文件折叠 + 虚拟滚动；单文件 diff 截断阈值与"展开全部"。
- [FTS5 中文分词弱（嵌入式注释多为中文）] → 符号检索不受影响；全文检索对中文以 trigram/自定义 tokenizer 评估，验证任务覆盖，不达标则降级记录为已知限制。
- [api 与 worker 同库并发] → SQLite WAL 只读连接不阻塞写；api 侧禁止任何写路径（浏览只读原则）。

## Migration Plan

1. 检索模块（api）+ 统一定位链接工具函数与单测
2. 浏览模块（api 只读文件服务 + 防穿越测试）
3. commits 表扩展 + 历史模块（列表回源/详情/对比/降级）
4. 前端三页面 + Shiki 高亮 + diff 组件
5. 以 FGV100 实测三类查询与历史浏览；中文全文检索效果评估记录

## Implementation Divergence

验证阶段（2026-09-17）发现的实现与上文决策的偏差，经用户确认选择「记录偏差」而非回退重做：

1. **决策 1 的检索机制改为 CLI 子进程，而非库直查。**
   - 决策原文：「检索走 codegraph 库直查……不包 CLI 子进程（避免解析开销与格式耦合）。同一进程内只读连接」。
   - 实现现状：符号检索与调用链经 `packages/codegraph-client` 的 `CodegraphQueryClient`
     **每次查询 spawn 一个 `codegraph` 子进程**（`query/callers/callees --json`，60s 超时）；
     全文检索走进程内 `node:sqlite` 只读直读项目 `.codegraph/codegraph.db` 的 FTS5。
   - 原因：change 2 已把 CLI 确立为 codegraph 的事实源（该工具无稳定库级 API），库直查需自行耦合其内部
     SQLite schema，上游升级即碎。取舍详见 `docs/superpowers/specs/2026-09-17-web-code-search-browse-design.md` 第 1 节。
   - 影响：每次检索多一次进程启动开销（实测可接受）；换来与 change 2 一致的单一事实源、免 schema 耦合。
2. **决策 4 的定位链接格式多一段产品位。**
   - 决策原文：`/browse/<project-slug>/<path>#L<line>`。
   - 实现现状：`/browse/<product-slug>/<project-slug>/<path>#L<line>`，由 `@kb/shared` 的 `buildBrowseUrl`
     统一产出，检索/浏览共用（例：`/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513`）。
   - 原因：项目 slug 仅在产品内唯一，URL 需产品位才能无歧义定位；两段式在跨产品场景会冲突。
   - 影响：本 change 首次定义该格式，无历史包袱；后续 AI 问答（change 5）与评审页（change 4）按实现格式复用。
