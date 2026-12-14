## 1. 检索后端

- [x] 1.1 codegraph-client 扩展：searchNodes/getCallers/getCallees/FTS 查询封装 + 单测
- [x] 1.2 检索 REST API：符号/调用链/全文三类端点，产品/项目过滤，结果带统一格式定位链接（/browse/...#L）
- [x] 1.3 定位链接工具函数与路径规范化（防穿越）单测

## 2. 代码浏览后端与前端

- [x] 2.1 只读文件服务：目录树（懒加载端点）、文件内容（1MB 上限、二进制检测）
- [x] 2.2 前端 browse 页：目录树组件 + Shiki 语法高亮 + 行定位滚动
- [x] 2.3 前端 search 页：结果列表、调用链视图、按项目过滤

## 3. SVN 历史

- [x] 3.1 commits 缓存表扩展与回源同步逻辑（滞后补齐）
- [x] 3.2 历史 REST API：列表（作者/时间/关键字过滤分页）、单提交 diff、两 revision 对比、服务器不可达降级
- [x] 3.3 前端 history 页：列表过滤、diff side-by-side 组件（分文件折叠/大 diff 截断）

## 4. 验证与收尾

- [x] 4.1 FGV100 实测：三类查询准确性抽样、目录树浏览、历史/diff/对比正确性
- [x] 4.2 中文全文检索效果评估，结论与（若需）降级策略记录
- [x] 4.3 E2E：检索→定位链接→浏览→历史→diff 全链路；未登录 401、路径穿越 403
- [x] 4.4 文档：用户使用指南（检索/浏览/历史）
- [x] 4.5 测试基建：int 集成套件串行化（`test:int` 加 `--no-file-parallelism`）——修复多 spec 并行共用 kb_test 互删夹具：browse 删共享 `fgv100` 致 search 后半段 404，master-key 删 `cred_enc` 非空项目致 worker 凭据用例取不到 `it-cred`
- [x] 4.6 修正 `/history` 的 syncing 判定（E2E 实测发现）：head 由 `svn info` 的仓库全局 HEAD 改为项目路径级最新版本（`svn log --limit 1`）——修复仓库其他目录的提交（真实 FGV100 r4157-4160 不在此分支）导致 `syncing` 恒真、每次读 `/commits` 重复入队、前端 `/history` 5 秒轮询不停止
- [x] 4.7 代码审查修复轮（`review_mode: standard`，范围 e6a2372..HEAD）：3 个 CRITICAL——`/browse` 路由 `*` 永不匹配（改 `:path(.*)?`）、DiffViewer 在 hunk 循环内重复渲染整文件、`tree` 漏 realpath 收口致符号链接可列 workdir 外目录（并补 ENOTDIR→404）；Important——head 探测改短超时+失败负缓存、LRU/钳位/未就绪 409 三处用例补强、`.vite` 构建缓存出库
