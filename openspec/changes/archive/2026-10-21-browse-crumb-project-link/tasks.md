# 任务清单

## 1. 接线断言（先红）

- [x] 在 `apps/web/src/views/project-browse-wiring.spec.ts`「文件头路径面包屑按 / 分段」块新增断言：首段是 `<router-link v-if="project" :to="projectUrl" class="crumb">{{ project.slug }}</router-link>`，`projectUrl` 由 `project.value.id` 拼出 `/projects/<id>`
- [x] 同一块新增断言：路径段的 `/` 分隔符无条件渲染（不再有 `v-if="i > 0"`）
- [x] 运行 `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts`，确认失败并记录 RED 证据

## 2. 实现

- [x] `BrowseView.vue` 新增 `projectUrl` 计算（`/projects/${project.value.id}`）
- [x] 模板 `.crumbs` 首部渲染项目 slug 的 `router-link`；路径段分隔符去掉 `i > 0` 条件
- [x] 重跑该 spec，确认通过

## 3. 回归与构建

- [x] `pnpm test:unit` 全量通过
- [x] `pnpm --filter @kb/web build` 退出码 0

## 4. 提交

- [x] `tweak: 浏览页面包屑首段展示项目名并可跳转项目详情`（只提交实现与断言 2 个文件）
