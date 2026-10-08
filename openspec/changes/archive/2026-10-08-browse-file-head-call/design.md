# Design: browse-file-head-call

## 修复方案（单方案）

`apps/web/src/views/BrowseView.vue:31`：

```diff
-            <b>{{ routePath }}</b>
+            <b>{{ routePath() }}</b>
```

与同文件既有正确用法（模板 `:product-slug="productSlug()"`、脚本 `routePath()`×2）完全同构：`routePath` 是读 `route.params.path` 的普通箭头函数，模板里必须显式调用取值。

回归防线：`apps/web/src/views/project-browse-wiring.spec.ts` 在「项目详情页 GitHub 化接线」describe 内补一条断言，钉 file-head 的 `<b>` 插值为 `{{ routePath() }}` 调用形态（并断言不出现裸 `{{ routePath }}`）。理由沿本仓 wiring 纪律：渲染细节不建渲染单测，用源码形态断言把「插值必须调用函数」钉住；vue-tsc 对此无感（函数对象可插值、类型合法）。

## 风险与边界

- 改动仅一行模板 + 一条测试断言，无接口/schema/行为面变化
- file-head 仅在文件加载成功（`html` 非空）后渲染，`routePath()` 在该分支下必然非空（openFromRoute 以它为加载前提），无空路径渲染边界
