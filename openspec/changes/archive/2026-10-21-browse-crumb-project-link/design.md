# 实现说明：面包屑首段 = 项目名

## 方案

`pathSegments` 保持「项目相对路径」坐标系不变（目录段点击、末段定位都依赖它）。在它前面单独渲染一个项目根段：

```vue
<span class="crumbs">
  <router-link v-if="project" :to="projectUrl" class="crumb">{{ project.slug }}</router-link>
  <template v-for="(s, i) in pathSegments" :key="s.path">
    <span class="crumb-sep">/</span>
    <a v-if="!s.last" class="crumb" @click="gotoDir(s.path)">{{ s.name }}</a>
    <b v-else class="crumb-current" @click="treeRef?.locate(s.path)">{{ s.name }}</b>
  </template>
</span>
```

```ts
/** 项目详情页地址：文件头首段（项目名）的跳转目标 */
const projectUrl = computed(() => (project.value ? `/projects/${project.value.id}` : ''));
```

## 关键点

- **分隔符**：项目段恒存在，所以每个路径段前都要有 `/`（原来 `i > 0` 才渲染）；根级文件变成 `fg100/README.md`，仍只有一个文件名段，不产生空段。
- **跳转语义**：项目段用 `router-link` 而不是 `gotoDir`——它离开 `/browse` 路由，不是目录视图；中键/键盘也按链接工作。`project` 为 null 时整页已是 `ProjectNotFound`（`v-if="notFound"`），因此 `projectUrl` 的空串分支不可达。
- **无新增请求**：`project.id` 来自 `onMounted` 的 `/projects` 列表。
- **样式复用**：`.crumb` 已有颜色/下划线与 `cursor: pointer`，无需新增规则。

## 测试策略

`.vue` 无渲染单测，沿用源码接线断言（同文件既有先例）：

1. 首段断言：`router-link` + `v-if="project"` + `{{ project.slug }}`，且 `projectUrl` 由 `project.value.id` 拼 `/projects/`。
2. 分隔符断言：`v-for="(s, i) in pathSegments"` 块内无条件渲染 `crumb-sep`（不再有 `i > 0` 条件）。
3. 既有断言（`gotoDir(s.path)`、`treeRef?.locate(s.path)`、末段定位不改路由）保持通过。

## 风险

- 空态：路径为空时不渲染文件头（`showHead` 依赖 `kind !== 'none'`），不存在「只有项目名」的孤立面包屑。
- 面包屑变长：超长路径由 `.crumbs { flex-wrap: wrap }` 换行，既有行为。
