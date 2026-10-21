---
comet_change: code-browse-navigation
role: technical-design
canonical_spec: openspec
archived-with: 2026-10-21-code-browse-navigation
status: final
---

# 代码浏览导航优化 Design Doc

## 1. 背景与现状

目标页面是文件浏览页 `BrowseView.vue`：`/browse/:productSlug/:projectSlug/:path(.*)?`，实际如 `http://192.168.50.33:8080/browse/router/fg100/src/router/config-F3X26Q-ECCEL-OEM-VPN-FF74400000065A4F`。项目详情页 `ProjectDetailView.vue` 复用同一个 `ProjectFileTree.vue`。

现状问题（`apps/web/src`）：

- `BrowseView.vue:141` `.tree-col { width: 320px; flex: none; }` 没有限高/内滚，目录展开会拉长整页。
- `ProjectFileTree.vue` 是懒加载 `el-tree`（`:load="loadNode"`、`node-key="path"`、`highlight-current`），没有定位 API；未展开的深层节点在 store 与 DOM 中都不存在。
- `BrowseView.vue:31` `<b>{{ routePath() }}</b>` 把整串路径当纯文本渲染。
- `ProjectDetailView.vue:566` `.tree-box { max-height: 72vh; overflow: auto; }` 在页面层产生滚动。

后端事实（`apps/api/src/browse/browse.service.ts`）：

- `GET /projects/:id/tree?path=` 只列一层，目录在前、文件带 `size`，跳过 `.` 开头条目；对文件路径 `readdir` 抛 `ENOTDIR` → 404。
- `GET /projects/:id/file?path=` 只接受文件；目录路径 → 404（`st.isFile()` 不成立）。
- 本变更不改任何后端接口。

## 2. 目标与非目标

**目标**

1. 左侧树在两页都有独立的 70vh 内滚，页面高度不随目录展开增长，且只有一层滚动。
2. 路由指向文件或目录时，树自动逐级展开祖先、高亮并滚动到目标；目录目标展开自身以显示子项。
3. `file-head` 路径按 `/` 分段：非末段目录链接跳转目录视图；末段点击定位当前路径。
4. 目录路径渲染目录浏览视图（复用 `/tree`），支持继续下钻与打开文件。

**非目标**

- 不改 `/tree`、`/file` 契约，不新增后端接口。
- 不新增目录专用路由；path 的文件/目录语义由树节点类型判定。
- 不做全量树加载、虚拟滚动、分页、服务端搜索。
- 不做无 path 根路径的默认目录列表（保持「左侧选择文件」空态）。

## 3. 总体方案

```
                     ┌─────────────────────────────┐
  路由 path 变化 ───▶ │ BrowseView.openFromRoute()   │
                     └──────────────┬──────────────┘
                                    │ await treeRef.locate(path)
                                    ▼
                     ┌─────────────────────────────┐
                     │ ProjectFileTree.locate()     │
                     │ 清过滤 → 逐级 expand 祖先    │
                     │ → 目标为目录则展开           │
                     │ → setCurrentKey + scrollInto │
                     │ → 返回 TreeNode | null       │
                     └──────────────┬──────────────┘
                                    │ node.leaf ?
                     ┌──────────────┴──────────────┐
                     ▼                             ▼
              loadFile(path)                loadDir(path)
              GET /file                     GET /tree
              Shiki + #L 行锚点             目录列表 UI
```

同一 `/browse` 路由承载两种视图；目录列表显式请求 `/tree`（方案 A），不读取 el-tree 内部 `childNodes`，避免依赖组件内部结构。

## 4. 详细设计

### 4.1 `ProjectFileTree.vue`

**模板结构**

```vue
<div class="pft">
  <el-input v-model="filterKw" ... class="filter" />
  <div class="tree-scroll">
    <el-tree
      ref="treeRef"
      lazy
      :load="loadNode"
      node-key="path"
      highlight-current
      :expand-on-click-node="false"
      :filter-node-method="filterNode"
      @node-click="onNodeClick"
    > ... </el-tree>
  </div>
</div>
```

```css
.pft { min-width: 0; }
.filter { margin-bottom: var(--kb-space-1); }
.tree-scroll { max-height: 70vh; overflow-y: auto; }
```

- 过滤框在滚动区外，固定可见；树体自滚。
- `:expand-on-click-node="false"`：点击行文本不再触发展开，展开箭头仍由 el-tree 自行处理，从而把「行点击 = 导航」「箭头点击 = 展开」分开。

**点击行为**

```ts
function onNodeClick(data: TreeNode): void {
  void router.push({
    path: `/browse/${props.productSlug}/${props.projectSlug}/${data.path}`,
  });
}
```

文件与目录使用同一路由形态；目录由 `BrowseView` 分流为目录视图。两页行为一致：详情页点击目录会进入浏览页的目录视图。

**定位 API**

```ts
export interface TreeNode { name: string; path: string; leaf: boolean; size?: number }

async function locate(path: string): Promise<TreeNode | null> {
  if (!path) return null;
  filterKw.value = '';                 // 过滤会 display:none 隐藏节点
  const parts = path.split('/').filter(Boolean);

  // 1) 等根层加载完成：第一段节点出现前有限重试
  const first = parts[0];
  if (!(await waitForNode(first))) return null;

  // 2) 逐级展开祖先（最后一段的父级为止）
  for (let i = 0; i < parts.length - 1; i++) {
    const prefix = parts.slice(0, i + 1).join('/');
    const node = treeRef.value?.getNode(prefix);
    if (!node) return null;
    if (!node.loaded) {
      await new Promise<void>((resolve) => node.expand(() => resolve()));
    } else if (!node.expanded) {
      node.expand();
    }
  }

  // 3) 目标节点：目录则展开自身以显示子项
  const target = treeRef.value?.getNode(path);
  if (!target) return null;
  if (!target.data.leaf && !target.expanded) {
    if (!target.loaded) {
      await new Promise<void>((resolve) => target.expand(() => resolve()));
    } else {
      target.expand();
    }
  }

  // 4) 高亮 + 滚到可视区
  treeRef.value?.setCurrentKey(path);
  target.$el?.scrollIntoView({ block: 'nearest' });
  return target.data as TreeNode;
}

defineExpose({ locate });
```

`waitForNode(key)` 用 `nextTick` + 短延迟做约 10 次重试（根层懒加载在组件挂载后异步完成）；超时返回 `null`。`locate` 全程不抛异常，页面按 `null` 走兜底。

**类型约束**：`treeRef` 的类型从仅 `filter` 扩展为 `filter / getNode / setCurrentKey` 的最小结构声明，避免引入 Element Plus 内部类型。

### 4.2 `BrowseView.vue`：路径分流

**状态**

```ts
const treeRef = ref<InstanceType<typeof ProjectFileTree> | null>(null);
const kind = ref<'none' | 'file' | 'dir'>('none');
const dirEntries = ref<TreeNode[]>([]);
const dirLoading = ref(false);
const dirErr = ref('');
let loadSeq = 0;
```

**分流**

```ts
async function openFromRoute(): Promise<void> {
  const p = routePath();
  const seq = ++loadSeq;
  resetAll();
  if (!project.value || !p) { kind.value = 'none'; return; }

  await nextTick();                                   // 等树挂载（project 刚赋值）
  const node = await treeRef.value?.locate(p);
  if (seq !== loadSeq) return;                        // 过期响应

  if (node && !node.leaf) {
    await loadDir(p, seq);
  } else if (node && node.leaf) {
    await loadFile(p);
  } else {
    // 树失败/路径不在树中：先按文件试；仅 404/ENOTDIR 才回退目录
    const r = await loadFile(p);   // 'ok' | 'missing' | 'error'
    if (r === 'missing' && seq === loadSeq) await loadDir(p, seq);
  }
}
```

`loadFile` 调整为返回 `'ok' | 'missing' | 'error'`（成功 ok；404/ENOTDIR 视为 missing；413/415/403/其它错误为 error 并复用现有 `fileErr` 文案）。只有 `missing` 才触发目录兜底，鉴权/越界/大文件等错误不会被误判成目录。`loadDir` 开始时清空 `fileErr`，避免兜底探测留下的「文件不存在」串到目录视图。`loadDir`：

```ts
async function loadDir(path: string, seq: number): Promise<void> {
  dirLoading.value = true;
  fileErr.value = '';
  try {
    const r = await api.get<TreeResp>(`/projects/${project.value!.id}/tree`, { params: { path } });
    if (seq !== loadSeq) return;
    kind.value = 'dir';
    dirEntries.value = [
      ...r.data.dirs.map((name) => ({ name, path: `${path}/${name}`, leaf: false })),
      ...r.data.files.map((f) => ({ name: f.name, path: `${path}/${f.name}`, leaf: true, size: f.size })),
    ];
  } catch (e) {
    if (seq !== loadSeq) return;
    kind.value = 'dir';
    dirEntries.value = [];
    dirErr.value = '目录加载失败';
  } finally {
    if (seq === loadSeq) dirLoading.value = false;
  }
}
```

**目录视图模板**（与文件视图共用一个 `.pane`）

```vue
<div class="file-head">
  <span class="crumbs"> ...面包屑... </span>
  <span class="loc" v-if="kind === 'dir'">{{ dirEntries.length }} 项</span>
  <span class="loc" v-else-if="fileMeta">...</span>
  <span class="spacer"></span>
  <el-button v-if="kind === 'file'" size="small" @click="goHistory">History</el-button>
</div>

<template v-if="kind === 'dir'">
  <el-alert v-if="dirErr" :title="dirErr" type="warning" show-icon :closable="false" />
  <el-skeleton v-else-if="dirLoading" :rows="6" animated />
  <el-empty v-else-if="!dirEntries.length" description="目录为空" />
  <ul v-else class="dir-list">
    <li v-for="e in dirEntries" :key="e.path" class="dir-row" @click="openEntry(e)">
      <TreeIcon :kind="e.leaf ? 'file' : 'dir'" />
      <span class="dir-name">{{ e.name }}</span>
      <span v-if="e.leaf && e.size != null" class="loc">{{ e.size }} 字节</span>
    </li>
  </ul>
</template>
```

`openEntry(e)` 统一 `router.push(/browse/${product}/${project}/${e.path})`，目录与文件都由 `openFromRoute` 再分流。

**保证**：目录路径不调用 `/file`（只有 `loadFile` 调用它）；目录视图不渲染 History。

### 4.3 面包屑

```ts
const pathSegments = computed(() => {
  const parts = routePath().split('/').filter(Boolean);
  return parts.map((name, i) => ({
    name,
    path: parts.slice(0, i + 1).join('/'),
    last: i === parts.length - 1,
  }));
});

function gotoDir(prefix: string): void {
  void router.push({ path: `/browse/${productSlug()}/${projectSlug()}/${prefix}` });
}
```

```vue
<span class="crumbs">
  <template v-for="(s, i) in pathSegments" :key="s.path">
    <span v-if="i" class="crumb-sep">/</span>
    <a v-if="!s.last" class="crumb" @click="gotoDir(s.path)">{{ s.name }}</a>
    <b v-else class="crumb-current" @click="treeRef?.locate(s.path)">{{ s.name }}</b>
  </template>
</span>
```

- 非末段一定是目录（路径前缀），点击 `router.push` → 目录视图 + 自动定位。
- 末段可能是文件或目录；点击只定位，不改变路由（符合「目录段跳转、当前段定位」）。
- 根级文件只有一段，不会产生空链接。
- 既有 `.file-head` 的 `position: sticky` 保留；链接色用 `var(--kb-link)`，分隔符用次要色。

### 4.4 项目详情页

`ProjectDetailView.vue`：

```css
/* 改前 */
.tree-box { ... max-height: 72vh; overflow: auto; }
/* 改后 */
.tree-box { border: 1px solid var(--kb-border); border-radius: 0 0 var(--kb-radius-lg) var(--kb-radius-lg); padding: 8px; }
```

滚动由组件 `.tree-scroll` 承担；`.repo-card` 的 `overflow: hidden` 只用于裁圆角，不产生第二层滚动。

## 5. 边界与错误处理

| 场景 | 行为 |
|---|---|
| 无 path（`/browse/p/p`） | 保持现有 `el-empty`「左侧选择文件」，不发请求 |
| 文件路径不存在 | `locate` → null；`/file` 404 → `fileErr='文件不存在'`（现有逻辑） |
| 目录路径不存在 | `/file` 404 → `/tree` 404 → 目录视图展示「目录加载失败」 |
| 根层尚未加载完 | `locate` 有限重试，超时返回 null，走兜底探测 |
| 过滤框有关键字 | `locate` 先清空过滤，再展开/高亮 |
| 路径段很深 | 每级一次 `/tree`（与手动展开同源），段数通常个位数 |
| 快速连续切换路径 | `loadSeq` 递增，过期响应直接丢弃，不覆盖新状态 |
| 浏览器前进/后退 | `watch(route.fullPath)` 复用 `openFromRoute`，定位幂等 |
| 空目录 | `el-empty description="目录为空"`，不显示文件错误 |
| 大目录（数千项） | 单次 `/tree` 返回一层，沿用现有行为，不做分页 |
| 路径含空格/中文 | vue-router 自动编解码；树节点 path 使用原始名称，push 时由 router 编码 |

## 6. 测试策略

本仓 `.vue` 无渲染单测，`vue-tsc` 是模板类型唯一防线，取数/跳转接线由源码断言把守（先例：`project-browse-wiring.spec.ts` 文件头）。

更新 `apps/web/src/views/project-browse-wiring.spec.ts`：

1. 删除「file-head 必须整串 `<b>{{ routePath() }}</b>`」断言，改为分段渲染断言（`split('/')`、`pathSegments`、`gotoDir`）。
2. 新增组件断言：`.tree-scroll` 含 `max-height: 70vh` + `overflow-y: auto`；`:expand-on-click-node="false"`；`defineExpose` 与 `async function locate`；`getNode`/`setCurrentKey`/`scrollIntoView`；`onNodeClick` 对目录也 push `/browse`。
3. 新增浏览页断言：目录视图调用 `/tree`（`loadDir` 内 `params: { path }`）；`kind === 'dir'` 分支渲染目录列表且 History 仅在 `kind === 'file'`；`loadSeq` 竞态守卫。
4. 新增详情页断言：`.tree-box` 不再含 `max-height`。
5. 保留：`.pane` 70vh 内滚、`.file-head` sticky、`BrowseView` 无 `function loadNode` / `function onNodeClick`。

命令：

```bash
pnpm test:unit
pnpm --filter @kb/web build      # 含 vue-tsc --noEmit
```

手工/浏览器验证（dev 服务）：

1. `/browse/router/fg100/src/router` 长目录：页面高度不变，滚轮只滚树。
2. 直接访问深层文件 URL：树逐级展开、文件高亮可见。
3. 直接访问目录 URL：右侧目录列表，树展开该目录。
4. 点击面包屑 `src`/`router`：URL 变为目录路径，右侧切换目录列表，树定位。
5. 树内点击目录行：进入目录视图；点击箭头：只展开/收起，右侧不变。
6. 项目详情页：只有一层滚动条；点击目录行进入浏览页目录视图。

## 7. 风险与缓解

| 风险 | 缓解 |
|---|---|
| el-tree 懒加载 `expand` 回调时序不稳 | 每级等待回调；根层有限重试；失败返回 null 走兜底 |
| 依赖 `getNode`/`setCurrentKey` 公共 API 的版本行为 | 仅使用 Element Plus 公开实例方法，不碰 store/Node 内部 |
| 目录列表与树各请求一次 `/tree` | 页面级低频操作，可接受；避免读取内部 `childNodes` 的脆弱性 |
| 清空过滤丢失用户输入 | 仅在路由切换或主动点击路径时发生，属可预期交互 |
| 详情页树高从 72vh 变 70vh | 与浏览页统一，视觉差异可忽略；验证阶段确认无布局跳动 |
| 既有测试断言失效导致 CI 红 | 同一变更内更新断言并运行 `pnpm test:unit` |

## 8. 实施顺序

1. `ProjectFileTree`：`.tree-scroll`、`expand-on-click-node=false`、目录行路由、`locate` + `defineExpose`。
2. `ProjectDetailView`：移除 `.tree-box` 的滚动声明。
3. `BrowseView`：`seq`/`kind` 状态、`openFromRoute` 分流、`loadDir`、目录视图模板。
4. `BrowseView`：面包屑分段与 `gotoDir`。
5. 更新接线测试 → `pnpm test:unit` → `pnpm --filter @kb/web build`。
6. dev 实测六个场景。

## 9. 兼容性与回滚

- 无 API/数据库/配置变更，只改前端三个文件 + 一个测试文件。
- 回滚：还原 `BrowseView.vue`、`ProjectFileTree.vue`、`ProjectDetailView.vue`、`project-browse-wiring.spec.ts` 即可；不影响后端。
- 目录路径与文件路径共用路由，旧书签（文件 URL）行为不变。

## 10. 已确认决策记录

- 范围：文件浏览页 + 项目详情页共享树一起改（用户确认）。
- 面包屑目录段：真跳转目录视图（用户确认）。
- 树内目录行：两页都跳转，展开箭头只展开/收起（用户确认）。
- 目录列表数据：显式 `/tree`（方案 A，用户确认）。
