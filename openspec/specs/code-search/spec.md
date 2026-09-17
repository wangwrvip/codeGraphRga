# code-search Specification

## Purpose
TBD - created by archiving change web-code-search-browse. Update Purpose after archive.
## Requirements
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

