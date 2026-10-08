# Proposal: browse-file-head-call

## 问题

web 管理端「代码浏览」页（/browse/:productSlug/:projectSlug/...）打开文件后，文件头（file-head）不显示文件路径，而是显示一段函数源码：

```
()=>typeof e.params.path=="string"?e.params.path:""
```

生产环境（服务器 1008 包）与 dev 环境均异常（dev 显示未压缩的同源函数体）。

## 根因

`apps/web/src/views/BrowseView.vue:31` 模板插值漏了调用括号：

```html
<b>{{ routePath }}</b>
```

`routePath` 是普通箭头函数（`BrowseView.vue:69`，非 computed/ref），Vue 插值对普通函数不做解包或调用，直接渲染其 `toString()`；生产构建压缩把 `route` 重命名为 `e`，即用户看到的字符串。

引入于提交 `735727e`（/browse 页初版），非 1008 包回归。漏网原因：本仓 web 测试纪律为 wiring 正则断言、不做 .vue 渲染单测（`project-browse-wiring.spec.ts` 文件头），而 `{{ 函数名 }}` 在 vue-tsc 类型上合法，类型防线无感；同文件其余三处用法（`:product-slug="productSlug()"`、`routePath()`×2）均正确带括号，仅此一处笔误。

## 修复目标

1. `BrowseView.vue:31` 补调用括号：`{{ routePath() }}`——file-head 显示当前文件路径
2. `project-browse-wiring.spec.ts` 补 wiring 断言钉住 file-head 插值必须是调用形态，防同类回归
3. 修完重打 ops-web 镜像传服务器

## 非目标

- 不改 `routePath` 的普通函数形态为 computed（同文件 productSlug/projectSlug 同风格且用法正确，保持一致）
- 不引入 .vue 渲染单测纪律（沿本仓 wiring 断言先例）
