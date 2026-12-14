# Acceptance evidence

<!-- comet-native:acceptance-evidence:start -->
[
  {
    "acceptance_id": "acceptance-1811b748351c304815c4239c66565d1a3f3dfff4919c47cd7ff626715841d5d6",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-5a0fecfe86666eead5f9718c3328aa77f56a99a74f8284bf2060c2b7ecd8977b",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/components/ReviewFilesPanel.vue",
      "apps/web/src/views/ReviewDetailView.vue"
    ]
  },
  {
    "acceptance_id": "acceptance-7c965c4446b55cbfd5dfd1df74556700835617f49ed00b335f730c8ccbdf3e8c",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/components/ReviewFilesPanel.vue",
      "apps/web/src/views/ReviewDetailView.vue"
    ]
  },
  {
    "acceptance_id": "acceptance-d4d4c43d903a052d235a8523ae11dcb16dfa16fb842d2f0a835b0b39813fc9d0",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/components/ReviewFilesPanel.vue",
      "apps/web/src/utils/diff-rows.spec.ts",
      "apps/web/src/utils/diff-rows.ts"
    ]
  }
]
<!-- comet-native:acceptance-evidence:end -->

# Commands and results

- `pnpm test:unit` — 通过：143 个测试文件、1597 条用例全部通过（2026-11-18）。
- `pnpm --filter @kb/web build` — 通过：`vue-tsc --noEmit && vite build` 成功。
- `comet native check review-detail-locate-comment` — 通过，receipt：`runtime/evidence/check-receipts/bc7414d2bd090463755ae09de4d70a996192fdebc808fb72f23e70b7fcbf88a0.json`。

# Skipped checks

- 浏览器端人工走查（实际滚动与高亮效果）未执行：当前环境无可用浏览器/headless 会话。定位链路由 `review-detail-wiring.spec.ts` 源码断言与 `diff-rows.spec.ts` 纯函数用例把守；本机 Docker 栈已更新后可在浏览器实测。

# Spec consistency

- `apps/web/src/components/ReviewCommentList.vue`：AI 意见与评审建议的带锚点条目显示「定位」，发出 `locate`；整体意见不显示。
- `apps/web/src/views/ReviewDetailView.vue`：接住 `locate`，用 nonce 记录目标；**定位成功**后才 `window.scrollTo({ top: 0 })`，失败走 `ElMessage.warning`。
- `apps/web/src/components/ReviewFilesPanel.vue`：接收 `focus`，先查文件清单、预取 diff、用 `hasVisibleNewLine` 预检行；全部通过才切换选中文件并发 `located`，否则只发 `locateMissed`，不改变当前视图。
- `apps/web/src/components/DiffViewer.vue`：可选 `focus`；命中行添加 `data-line`，只滚动 `.diff` 容器到该行并加 2 秒高亮；未传 focus 时行为不变。
- `apps/web/src/utils/diff-rows.ts`：新增 `hasVisibleNewLine`，把「行是否在默认可显示 diff 内」变成可测纯函数。

# Known limitations and risks

- 预检按默认 2000 行截断判断；超过截断的内容行即使手动「展开全部」也无法定位（按「行不在当前差异中」提示）。
- `DiffViewer` 的 `locateMissed` 是防御路径：预检已覆盖文件/行不可见，只有渲染竞态才会触发。
- 历史 diff 页与浏览页不传 `focus`，行为不变。

# Conclusion

AI 意见与评审建议的定位入口、成功跳转与高亮、失败只提示不跳转均已实现并有单测/构建证据。结论：pass。
