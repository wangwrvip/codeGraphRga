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
