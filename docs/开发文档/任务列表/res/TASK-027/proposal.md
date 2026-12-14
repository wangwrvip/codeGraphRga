# 浏览页右侧内容被 file-head 遮挡（hotfix）

## 问题描述

代码浏览页（`/browse/:product/:project/*path`）右侧文本展示区滚动时，代码行会向上钻到 `.file-head`（路径面包屑条）**底下并被完全遮住**，读不到正被 header 盖住的那一行；同时 header 在滚动瞬间会先跳到卡片内边框最上沿，把 `.kb-card` 的 20px 留白吃掉，视觉上像"内容往上窜"。

现象在以下两种浏览状态都出现：

- 文件视图：滚动 `.code` 所在面板
- 目录视图：滚动 `.dir-list` 所在面板

## 根因分析

`apps/web/src/views/BrowseView.vue`：

```css
.pane { flex: 1; min-width: 0; max-height: 80vh; overflow-y: auto; }   /* 滚动容器 */
.file-head { ...; position: sticky; top: 0; background: var(--kb-bg-card); z-index: 1; }
```

1. `.file-head` 是 `.pane` 的**子元素**，`.pane` 同时是滚动容器。`sticky` 只在同一滚动容器内生效，因此它粘在滚动视口顶边，内容从它下方穿过，被不透明的 `--kb-bg-card`（`#FFFFFF`）盖住。
2. 滚动容器的裁剪线在**卡片上沿**（`.pane` 的 padding box 顶边），不在 header 下沿。所以不存在"内容停在 header 下面"的边界，遮挡是结构性的，加阴影/改背景色都无法消除。
3. `.pane` 同时挂着 `.kb-card`，带 `padding: var(--kb-space-5)`（20px）。`sticky` 的 `top: 0` 以 padding box 为基准，一滚动 header 就会先上移吃掉这 20px 留白。

引入时间：`219b4e3`（2026-09-22，"文件点击后的文本展示面限高内滚"）给面板加 80vh 限高内滚时为保住路径可见性，选择在**同一个滚动容器**里 sticky；本次 `code-browse-navigation` 只替换了 header 内部内容（面包屑），没有触碰结构。

## 修复目标

- 右侧内容的滚动区域与 `.file-head` 分离：任何滚动位置下，内容都只在自己的滚动区内移动，不会被 header 覆盖。
- `.file-head` 恒可见（保持现有"滚动时路径可见"的收益）。
- `#L` 行锚点滚动（`scrollToHashLine`）仍然工作，落点在新滚动容器内。
- 不改后端接口、不改路由、不改 delta spec 的验收场景。

## 范围与非目标

- **范围内**：`apps/web/src/views/BrowseView.vue` 的结构与样式；`project-browse-wiring.spec.ts` 中把旧行为（`sticky` + 单层滚动）钉死的断言。
- **非目标**：`DiffViewer.vue` 的按文件 `sticky` 保持不变——多文件 diff 中每个文件头承担"当前正在看哪个文件"的职责，同一时刻只有最上面那个粘住，属于设计意图（见其 CSS 注释）；它面对的已发生遮挡只在单个长文件内部，且换文件会归零滚动，不与本 bug 同源。
- **非目标**：文件树、路由、面包屑交互逻辑。
