# code-browse Specification

## Purpose
TBD - created by archiving change web-code-search-browse. Update Purpose after archive.
## Requirements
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

