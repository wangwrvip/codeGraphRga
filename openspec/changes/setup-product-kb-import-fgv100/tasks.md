## 1. 目录规范与根索引边界

- [x] 1.1 创建 `products/` 目录骨架（`surveillance/` 实建，`router/`、`industrial-pc/`、`mcu/` 按规范预留说明写入文档而非空目录）
- [x] 1.2 配置根 `codegraph.json`：`exclude: ["products/"]`（文件不存在则新建），并在知识库文档中记录根索引职责边界
- [x] 1.3 重建根索引并验证排除生效：根目录查询不返回 `products/` 下任何符号

## 2. FGV100 SVN 导入

- [x] 2.1 【前置：用户提供 SVN 仓库地址与凭据】连通性验证 `svn info <url>`，失败则阻塞报告（含证书/凭据问题的处理说明）
- [x] 2.2 `svn checkout` 导入至 `products/surveillance/fgv100/`，完成后 `svn info`、`svn log -l 10` 验证工作副本可用
- [x] 2.3 实测记录代码规模/语言分布/目录结构（是否含厂商 SDK 大树），写入导入记录

## 3. 项目索引与质量验证

- [x] 3.1 视 2.3 结论配置项目级 `codegraph.json`（exclude 厂商 SDK 大目录 / deprioritize 通用名目录），在 `products/surveillance/fgv100/` 内执行 `codegraph init` 建索引
- [x] 3.2 验证符号/调用链检索：对核心模块代表性函数执行 `codegraph explore` / `callers`，确认返回源码与调用路径；记录 C/C++ 覆盖情况（含中文注释文件）
- [x] 3.3 验证影响面查询：对已知被多处调用的函数执行 `codegraph impact`，确认影响半径可用；结论写入验证报告
- [x] 3.4 若 3.2/3.3 发现解析质量问题，调整 exclude/deprioritize 后重建索引并复验，最终结论沉淀

## 4. 知识库文档与收尾

- [x] 4.1 编写知识库说明文档（README）：产品/项目层级、命名规范、索引策略（根排除+每项目独立）、SVN 导入与同步维护方式、平台蓝图入口（引用 `.comet/batches/product-code-kb-platform.json`）
- [x] 4.2 在 CLAUDE.md/AGENTS.md 增补知识库结构速览（产品数据区只读、查询用 projectPath）
- [x] 4.3 汇总本 change 验证证据（索引统计、查询样例输出）供 verify 阶段使用
