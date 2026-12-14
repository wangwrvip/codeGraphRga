## MODIFIED Requirements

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
