# 文件头面包屑补上项目根段（tweak）

## 动机

浏览页 `file-head` 现在只展示项目内相对路径（如 `src/Makefile`），读者看不出这是哪个项目，也没有从文件浏览回到项目概览的路径级入口（右上角虽有「← 项目首页」，但与路径本身脱节）。GitHub blob 页的面包屑首段是仓库名，点击回仓库首页——按同样的心智模型，首段应是项目名。

## 目标

- 文件头首段渲染项目 slug（如 `fg100`），完整形态为 `fg100/src/Makefile`。
- 点击项目名跳转项目详情页 `/projects/<project.id>`（id 取页面已加载的 `project`，不新增请求）。
- 后续路径分段行为不变：目录段跳目录视图、末段只定位、根级文件不产生空段。

## 范围

- `apps/web/src/views/BrowseView.vue`：模板首段与分隔符、`projectUrl` 计算。
- `apps/web/src/views/project-browse-wiring.spec.ts`：新增/调整接线断言。
- delta spec 修改「文件头路径分段链接」requirement。

**非目标**：不改路由结构、不改 `pathSegments` 的路径坐标系、不在面包屑中加入产品 slug（用户明确只要项目名）、不改左侧树定位逻辑。
