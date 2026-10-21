# code-browse Specification

## Purpose
TBD - created by archiving change web-code-search-browse. Update Purpose after archive.

## Requirements

### Requirement: 目录树与文件浏览
系统 SHALL 提供项目内目录树导航（支持折叠/过滤）与文件内容查看（语法高亮，按扩展名识别语言）；浏览 SHALL 严格只读——不提供任何编辑、保存、删除入口；文件读取 SHALL 限制在所属项目工作副本范围内（路径穿越防护）。文件头（路径面包屑与元信息）SHALL 固定在内容滚动区之外并保持可见；右侧文件内容与目录列表 SHALL 在文件头下方的独立容器内滚动，任何滚动位置下 MUST NOT 被文件头覆盖。

#### Scenario: 浏览文件
- **WHEN** 用户在目录树中选择一个 .c 文件
- **THEN** 页面以 C 语法高亮展示内容，行号可定位（配合 URL 行参数滚动）

#### Scenario: 路径穿越防护
- **WHEN** 请求构造 `../` 越出项目目录的路径
- **THEN** 请求被拒绝（403/404），不泄露项目外任何文件

#### Scenario: 二进制与大文件
- **WHEN** 用户选择二进制或超过大小阈值的文件
- **THEN** 页面提示不可预览并给出文件大小信息，不渲染内容

#### Scenario: 长内容滚动不被文件头遮挡
- **WHEN** 用户在浏览页向下滚动超过面板高度的文件内容或目录列表
- **THEN** 内容在文件头下方的独立滚动区内移动，滚动中的行或条目在文件头下沿被裁切，不会被文件头覆盖；文件头保持可见且不随内容滚动

### Requirement: 文件树独立滚动

`ProjectFileTree` 渲染的左侧文件树 SHALL 在组件内部拥有独立的限高滚动区域：过滤框保持固定，树体超出高度时由树体自身滚动。文件浏览页与项目详情页 SHALL 均只保留这一层滚动，页面整体高度 MUST NOT 随目录展开而增长。

#### Scenario: 展开多级目录只滚动树

- **WHEN** 用户在左侧树中连续展开多级目录，节点总高度超过容器限高
- **THEN** 树体出现纵向滚动条，过滤框与页面其它区域位置不变

#### Scenario: 两页各自只有一层滚动

- **WHEN** 用户分别在文件浏览页和项目详情页展开目录并滚动
- **THEN** 每页的树只有一层滚动容器，不出现嵌套滚动条；页面与右侧内容不随树滚动

#### Scenario: 滚轮作用于树内部

- **WHEN** 鼠标位于左侧树容器上并滚动滚轮
- **THEN** 只有树内容滚动，页面与右侧文件内容不随之滚动

### Requirement: 打开路径后树自动定位

当浏览页路由指向文件或目录时，文件树 SHALL 逐级加载并展开其祖先目录，将目标节点高亮并滚动至树容器可视区，并返回该节点的类型（文件/目录）。定位 SHALL 由显式触发（路由变化或路径链接点击）驱动；项目详情页复用同一组件但未触发定位时，行为 MUST 保持现状。

#### Scenario: 直接访问文件 URL

- **WHEN** 用户直接访问 `/browse/<product>/<project>/src/router/config-f3x26tb-gw-second-tf-ftpd`
- **THEN** 左侧树逐级展开 `src`、`router`，并高亮、滚动到 `config-f3x26tb-gw-second-tf-ftpd` 节点

#### Scenario: 直接访问目录 URL

- **WHEN** 用户直接访问 `/browse/<product>/<project>/src/router`
- **THEN** 左侧树展开并高亮 `src/router` 目录，右侧渲染该目录的浏览视图

#### Scenario: 目录目标展开以显示子项

- **WHEN** 定位的目标路径是目录
- **THEN** 左侧树展开该目录并高亮，树中可见其直接子目录与文件

#### Scenario: 树内切换文件后重新定位

- **WHEN** 用户点击树中另一个文件，路由随之变化
- **THEN** 树展开新文件的祖先目录，高亮并滚动到新文件节点

#### Scenario: 过滤关键字遮挡目标节点

- **WHEN** 过滤框中存在关键字，导致目标节点在树中被隐藏
- **THEN** 定位前清空过滤条件，使目标节点可见后再展开、高亮并滚动到该节点

#### Scenario: 定位失败不影响浏览

- **WHEN** 目标路径在树中不存在，或某一级目录加载失败
- **THEN** 定位过程安静结束，不抛出未捕获异常；右侧照常展示文件或目录视图，或展示既有错误提示

### Requirement: 文件头路径分段链接

文件头（`file-head`）展示的当前路径 SHALL 以项目 slug 为根段，按 `/` 逐段渲染（例如 `fg100/src/Makefile`）。项目段 SHALL 渲染为可点击链接，点击后 SHALL 跳转到项目详情页 `/projects/<id>`。其后的每个目录段 SHALL 渲染为可点击链接：点击后 SHALL 跳转到该目录的浏览视图（更新 URL 中的 path 为目录路径），同时左侧树展开并定位到该目录。最后一段为文件时 SHALL 可点击并定位当前文件；最后一段为目录时点击只定位该目录。根级文件 MUST NOT 渲染空目录段或空链接。

#### Scenario: 多级路径逐段可点

- **WHEN** 当前文件路径为 `src/router/config-f3x26tb-gw-second-tf-ftpd`
- **THEN** 文件头依次展示 `fg100`、`src`、`router`、`config-f3x26tb-gw-second-tf-ftpd`，其中 `fg100`、`src` 与 `router` 为可点击链接

#### Scenario: 点击项目名进入项目详情

- **WHEN** 用户点击文件头首段的项目名 `fg100`
- **THEN** 页面跳转到该项目详情页 `/projects/<id>`，不再停留在浏览页

#### Scenario: 点击目录段跳转目录视图

- **WHEN** 用户点击文件头中的 `router` 链接
- **THEN** URL 中的 path 变为 `src/router`，右侧渲染该目录的浏览视图，左侧树展开并高亮 `src/router`

#### Scenario: 根级文件不产生空链接

- **WHEN** 当前文件是根目录下的 `README.md`
- **THEN** 文件头展示项目名 `fg100` 与文件名 `README.md` 两段，不出现空目录段或空链接

### Requirement: 目录浏览视图

当浏览页路由的 path 指向目录时，右侧 SHALL 渲染目录浏览视图：展示该目录的直接子目录与文件（目录在前、按名排序，文件附带大小），MUST NOT 请求文件内容接口。点击子目录 SHALL 进入更深一层的目录视图，点击文件 SHALL 进入文件视图。空目录 SHALL 展示明确的空状态；目录视图 MUST NOT 展示针对文件内容的 History 按钮。

#### Scenario: 目录视图列出子项

- **WHEN** 用户访问 `/browse/<product>/<project>/src/router`
- **THEN** 右侧列出 `router` 下的子目录与文件，目录在前，文件显示大小

#### Scenario: 从目录进入更深目录或文件

- **WHEN** 用户在目录视图中点击子目录或文件
- **THEN** 点击目录进入该目录的浏览视图；点击文件进入文件视图，左侧树同步定位

#### Scenario: 树内点击目录行进入目录视图

- **WHEN** 用户在左侧树中点击目录行（非展开箭头）
- **THEN** 进入该目录的浏览视图并定位高亮该目录；文件浏览页与项目详情页行为一致

#### Scenario: 展开箭头只展开或收起

- **WHEN** 用户点击树中目录行的展开箭头
- **THEN** 仅展开或收起该目录，右侧内容与当前路由保持不变

#### Scenario: 空目录

- **WHEN** 目标目录没有任何非隐藏子项
- **THEN** 右侧展示「目录为空」空状态，不显示文件读取错误

#### Scenario: 目录路径不回退成文件请求

- **WHEN** 路由 path 指向目录
- **THEN** 页面不调用 `/projects/:id/file`，不出现「文件不存在」错误提示
