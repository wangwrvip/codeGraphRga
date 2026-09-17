# FGV100 导入记录

- SVN URL：https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple（匿名只读，自签证书，统一 --trust-server-cert-failures unknown-ca）
- 导入方式：svn checkout 全量（设计文档方案 A），保留 .svn 工作副本

## 根索引职责边界（tasks.md 1.2）

- 仓库根新建 `codegraph.json`：`{"exclude": ["products/"]}`。
- 根索引只覆盖知识库元结构与文档（openspec/、docs/、.comet/ 等）；产品代码一律在项目目录内建独立索引。
- 根级排除一律走根 `codegraph.json`（本仓库非 git、无 .gitignore）；后续若出现 `mirror/` 等其他数据区，同步追加 exclude。
