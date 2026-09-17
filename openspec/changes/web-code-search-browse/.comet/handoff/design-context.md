# Comet Design Handoff

- Change: web-code-search-browse
- Phase: design
- Mode: compact
- Context hash: 34d09e54b854c79fbbc59b0300c70b4ac1d4d2f005f702e88d232219beb13a9e

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/web-code-search-browse/proposal.md

- Source: openspec/changes/web-code-search-browse/proposal.md
- Lines: 1-27
- SHA256: b6328836d1ce46ae613b9efb49e023a66352be825b6435528ee8ec2ea505b7fc

```md
## Why

平台基座（web-kb-platform-foundation）完成后，代码已在库、索引已建成，但用户只能靠命令行查询。知识库的核心用户价值——检索代码、看代码、查提交历史——需要 Web 界面交付给团队每一位成员。

## What Changes

- 检索 API 与页面：符号检索（searchNodes）、调用链查询（callers/callees）、全文检索（FTS5），支持按产品/项目过滤
- Web 代码浏览器：目录树 + 文件内容语法高亮查看（工作副本直读，只读）
- SVN 历史浏览：提交记录列表（项目/作者/时间/关键字过滤，commits 缓存表加速）、单提交详情（说明+改动文件+diff 渲染）、任意两 revision 对比
- 检索结果与代码位置互链（后续 AI 问答与评审页复用同一套定位链接格式）

## Capabilities

### New Capabilities
- `code-search`: 代码检索——符号/调用链/全文三类查询，按产品/项目过滤，返回可定位到代码浏览器的链接
- `code-browse`: 代码浏览——目录树导航与文件语法高亮查看，严格只读
- `svn-history-view`: SVN 历史浏览——提交记录列表与过滤、单提交 diff、任意两版本对比

### Modified Capabilities

（无）

## Impact

- 新增 apps/api 检索/历史模块与 apps/web 页面；新增 commits 缓存表（依赖 change 2 的数据模型扩展）
- 依赖 packages/codegraph-client 与 packages/svn-client
- FGV100 成为首个可检索/可浏览/可查历史的项目

```

## openspec/changes/web-code-search-browse/design.md

- Source: openspec/changes/web-code-search-browse/design.md
- Lines: 1-38
- SHA256: f32ecda4c883ee9ea6817c128db34c5a2b814fb078b72fab54f8666b8412bf6a

```md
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

```

## openspec/changes/web-code-search-browse/tasks.md

- Source: openspec/changes/web-code-search-browse/tasks.md
- Lines: 1-24
- SHA256: 1d8e733dca79d76a05ddd48bcfd1f50a64b7fb6bc1aa80e80bb3d4dd50b14c5a

```md
## 1. 检索后端

- [ ] 1.1 codegraph-client 扩展：searchNodes/getCallers/getCallees/FTS 查询封装 + 单测
- [ ] 1.2 检索 REST API：符号/调用链/全文三类端点，产品/项目过滤，结果带统一格式定位链接（/browse/...#L）
- [ ] 1.3 定位链接工具函数与路径规范化（防穿越）单测

## 2. 代码浏览后端与前端

- [ ] 2.1 只读文件服务：目录树（懒加载端点）、文件内容（1MB 上限、二进制检测）
- [ ] 2.2 前端 browse 页：目录树组件 + Shiki 语法高亮 + 行定位滚动
- [ ] 2.3 前端 search 页：结果列表、调用链视图、按项目过滤

## 3. SVN 历史

- [ ] 3.1 commits 缓存表扩展与回源同步逻辑（滞后补齐）
- [ ] 3.2 历史 REST API：列表（作者/时间/关键字过滤分页）、单提交 diff、两 revision 对比、服务器不可达降级
- [ ] 3.3 前端 history 页：列表过滤、diff side-by-side 组件（分文件折叠/大 diff 截断）

## 4. 验证与收尾

- [ ] 4.1 FGV100 实测：三类查询准确性抽样、目录树浏览、历史/diff/对比正确性
- [ ] 4.2 中文全文检索效果评估，结论与（若需）降级策略记录
- [ ] 4.3 E2E：检索→定位链接→浏览→历史→diff 全链路；未登录 401、路径穿越 403
- [ ] 4.4 文档：用户使用指南（检索/浏览/历史）

```

## openspec/changes/web-code-search-browse/specs/code-browse/spec.md

- Source: openspec/changes/web-code-search-browse/specs/code-browse/spec.md
- Lines: 1-16
- SHA256: 16bd19adb4a1851215ddc8d88b15e1cb2c1e385560a258ab100551c8245bd57d

```md
## ADDED Requirements

### Requirement: 目录树与文件浏览
系统 SHALL 提供项目内目录树导航（支持折叠/过滤）与文件内容查看（语法高亮，按扩展名识别语言）；浏览 SHALL 严格只读——不提供任何编辑、保存、删除入口；文件读取 SHALL 限制在所属项目工作副本范围内（路径穿越防护）。

#### Scenario: 浏览文件
- **WHEN** 用户在目录树中选择一个 .c 文件
- **THEN** 页面以 C 语法高亮展示内容，行号可定位（配合 URL 行参数滚动）

#### Scenario: 路径穿越防护
- **WHEN** 请求构造 `../` 越出项目目录的路径
- **THEN** 请求被拒绝（403/404），不泄露项目外任何文件

#### Scenario: 二进制与大文件
- **WHEN** 用户选择二进制或超过大小阈值的文件
- **THEN** 页面提示不可预览并给出文件大小信息，不渲染内容

```

## openspec/changes/web-code-search-browse/specs/code-search/spec.md

- Source: openspec/changes/web-code-search-browse/specs/code-search/spec.md
- Lines: 1-23
- SHA256: aaf054c9c48dbc1b183511930b8da51b688c448dc6bfaaa24d90ee52963f62db

```md
## ADDED Requirements

### Requirement: 符号与调用链检索
系统 SHALL 提供符号检索（按名称模糊/精确）、指定符号的调用者（callers）与被调用（callees）查询、全文检索（FTS5），所有查询 SHALL 支持按产品/项目过滤；结果 SHALL 包含符号元信息与定位链接（项目、文件、行号），可跳转到代码浏览器。

#### Scenario: 按项目检索符号
- **WHEN** 用户选择项目 fgv100 并搜索某核心函数名
- **THEN** 返回该项目的匹配符号列表，每项含文件路径与行号定位链接

#### Scenario: 查看调用链
- **WHEN** 用户在某符号详情页点击"调用者"
- **THEN** 列出该项目内调用该符号的位置，点击可跳转到对应源码

#### Scenario: 全文检索
- **WHEN** 用户输入代码片段或注释关键字做全文检索
- **THEN** 返回匹配文件与片段，按项目过滤生效

### Requirement: 检索结果定位链接
检索与调用链结果 SHALL 生成统一的定位链接格式（project + path + line），该格式 SHALL 同时被后续 AI 问答（change 5）与评审页（change 4）复用。

#### Scenario: 链接跳转
- **WHEN** 用户点击检索结果中的定位链接
- **THEN** 代码浏览器打开对应项目文件并滚动到对应行

```

## openspec/changes/web-code-search-browse/specs/svn-history-view/spec.md

- Source: openspec/changes/web-code-search-browse/specs/svn-history-view/spec.md
- Lines: 1-26
- SHA256: b99f207fabec891140015b3ccd25c60a2ce693c01a50f519ae5cb30ab97451ee

```md
## ADDED Requirements

### Requirement: 提交记录浏览
系统 SHALL 提供项目提交记录列表：默认读取 commits 缓存表（由同步管道/监听写入），支持按作者、时间段、关键字过滤与分页；缓存未命中或滞后时 SHALL 回源 `svn log` 并补写缓存。

#### Scenario: 列表与过滤
- **WHEN** 用户打开项目提交历史并按作者过滤
- **THEN** 列表仅显示该作者的提交（revision、时间、说明、改动文件数）

### Requirement: 单提交详情与 diff
系统 SHALL 展示单次提交的说明、作者、时间、改动文件清单与逐文件 diff（side-by-side 渲染）；diff 数据按需从 `svn diff -c <rev>` 获取，SHALL 支持任意两 revision 的目录级对比。

#### Scenario: 查看单提交
- **WHEN** 用户点击某条提交记录
- **THEN** 展示该 revision 的完整 diff，新增/删除行高亮

#### Scenario: 两版本对比
- **WHEN** 用户选择 r100 与 r150 进行对比
- **THEN** 返回两 revision 间的累积变更文件与 diff

### Requirement: 历史查询降级
当 SVN 服务器不可达时，历史页面 SHALL 仍可展示 commits 缓存表中的已有记录并明确标注数据截止时间；diff 类按需查询失败时 SHALL 返回友好错误与重试入口。

#### Scenario: 服务器不可达
- **WHEN** SVN 服务器连接失败时浏览提交历史
- **THEN** 页面展示缓存数据与"数据截止于 T 时刻"提示，不白屏

```
