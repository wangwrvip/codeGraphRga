# Acceptance evidence

<!-- comet-native:acceptance-evidence:start -->
[
  {
    "acceptance_id": "acceptance-938517000d1a25e4a5f51392e7dd24ed545ad8f88f7020c6ad0d194b671b4c75",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/ReviewDetailView.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-a7d45ab7bb4e564b672829922843440b830ae93848da975a392396bfcaeedd18",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/ReviewDetailView.vue"
    ]
  },
  {
    "acceptance_id": "acceptance-ba0488e51432d3ecb9e70721799770442e9796c2f08f22c2b41d7e9e86576f16",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts",
      "apps/web/src/views/review-view-model.ts"
    ]
  }
]
<!-- comet-native:acceptance-evidence:end -->

# Commands and results

- `pnpm test:unit` — 通过：143 个测试文件、1592 条用例全部通过（2026-11-18）。
- `pnpm --filter @kb/web build` — 通过：`vue-tsc --noEmit && vite build` 成功。
- `comet native check review-detail-remove-anchor-index` — 通过，receipt：`runtime/evidence/check-receipts/39ab97a4ef89aa7483ead220198bad910402711d099745cdb87df8fb3560fea9.json`。

# Skipped checks

- 浏览器端人工走查（删除索引后的实际布局）未执行：当前环境无可用浏览器/headless 会话；模板由 `vue-tsc` 构建期检查与 `review-detail-wiring.spec.ts` 源码断言把守。

# Spec consistency

- `apps/web/src/components/ReviewCommentList.vue`：锚点索引列表、「还没有行级评论」空态与 `anchor` 事件已移除；区块改名为「手动写行级评论」，表单保留。
- `apps/web/src/views/ReviewDetailView.vue`：顶部锚点输入框、`openComposer` / `submitComment` 与 `@anchor` 接线已移除。
- `apps/web/src/views/review-view-model.ts`：不再有调用方的 `anchorTargets` / `commentsAt` 已删除；`parseAnchorInput` 保留给手输表单。
- `review-detail-wiring.spec.ts` 新增断言：索引与 `anchor` 事件已移除、顶部 composer 不再出现、手输表单仍在。

# Known limitations and risks

- 浏览器端视觉未实测（见 Skipped checks）。
- 二进制/无 diff 文件不再有锚点索引入口，只能使用「手动写行级评论」表单补录（这是 D1 的预期范围）。

# Conclusion

失效的锚点索引与顶部输入框已移除，手输表单与 diff 行内「＋」保留；单测、web 构建与内置 check 全部通过。结论：pass。
