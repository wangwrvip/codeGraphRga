# 修复方案：file-head 移出滚动容器

## 方案（单一）

把右侧面板拆成"固定头 + 独立滚动体"，滚动只发生在头下面的容器里：

```vue
<div class="pane kb-card">
  <div v-if="showHead" class="file-head"> …面包屑 / 元信息 / History… </div>
  <div class="pane-body">
    <el-alert v-if="fileErr" … />
    <el-skeleton v-else-if="loading" … />
    <template v-else-if="kind !== 'none'">
      <div v-if="kind === 'file'" class="code" ref="codeEl" v-html="html"></div>
      <template v-else> …目录列表 / 空态… </template>
    </template>
    <el-empty v-else description="左侧选择文件" />
  </div>
</div>
```

```css
/* 卡片本身不再滚动：纵向 flex，头固定，滚动交给 .pane-body */
.pane { flex: 1; min-width: 0; max-height: 70vh; display: flex; flex-direction: column; overflow: hidden; }
/* 头不再是 sticky：它是流的第一个子项，flex: none 保证不被压缩；下边框划出裁剪边界 */
.file-head { display: flex; gap: 12px; align-items: baseline; padding: 6px 0; flex: none;
  border-bottom: 1px solid var(--kb-border); }
/* 唯一滚动层：min-height: 0 是 flex 子项能收缩的前提，否则内容会把容器撑高、overflow 失效 */
.pane-body { flex: 1; min-height: 0; overflow-y: auto; }
```

`showHead` = `!fileErr && !loading && kind !== 'none'`：错误/骨架/空态时没有路径可显示，头不渲染，避免出现"空白头 + 提示"的双层结构。

## 为什么这样改

- **裁剪边界问题**：内容被覆盖的根因是滚动容器的裁剪线在卡片上沿，而 `.pane-body` 的上边界正好贴着 header 下沿，内容滚到边界就被裁掉，不可能出现在 header 背后。
- **padding 被吃的问题**：header 回到正常流，不再按 scrollport 计算 `top`，`--kb-space-5` 的 20px 留白恒定保留。
- **`#L` 锚点**：`scrollToHashLine` 用 `scrollIntoView({ block: 'center' })`，浏览器自动选择最近的滚动祖先——改造后是 `.pane-body`，无需改代码。

## 否掉的备选

| 备选 | 否掉原因 |
|---|---|
| 去掉 `sticky`，header 随内容滚走 | 长文件滚到中间就看不到路径与 History 入口，等于回退 219b4e3 的收益 |
| 保留 sticky，只加下边框/阴影 | 遮挡是结构性的，视觉补偿不能消除"内容被盖住"，只是让边界更明显 |
| 给 `.code` / `.dir-list` 各自加限高滚动 | 滚动目标变成多个（文件、目录、空态各不相同），且 alert/skeleton 状态没有归属容器；单滚动体更简单 |

## 测试策略

仓库约束：`.vue` 不做渲染单测，DOM 行为靠源码断言（`project-browse-wiring.spec.ts` 文件头已声明）。

1. **RED**：先把 `project-browse-wiring.spec.ts` 中两条钉住旧行为的断言改成钉住新契约，跑该 spec 确认失败：
   - `.pane` 不再 `overflow-y: auto`，而是 `display: flex; flex-direction: column; overflow: hidden`
   - 存在 `.pane-body { … overflow-y: auto }`
   - `.file-head` 不再出现 `position: sticky`
   - 模板中 `.file-head` 在 `.pane-body` **之前**（平级兄弟，不在滚动容器内）
2. **GREEN**：改 `BrowseView.vue` 后同 spec 通过。
3. **回归**：`pnpm test:unit` 全量 + `pnpm --filter @kb/web build`（`vue-tsc --noEmit && vite build`）。
4. 浏览器走查（可选，人工）：打开深层文件，滚动内容确认行在 header 下沿被裁掉而不是被盖住；确认 `#L` 锚点仍能定位。

## 风险

- 高度口径变化：`.pane` 仍是 `max-height: 70vh`，但 20px padding 现在恒定占用，可视内容高度比原先 sticky 吸附后少约 20px。属预期（原来那 20px 是被 header 吃掉的）。
- 源码断言对格式敏感：断言需容忍多行/换行（沿用现有 `[^}]*` + `s` 标志写法）。
