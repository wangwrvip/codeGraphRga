# Acceptance evidence

<!-- comet-native:acceptance-evidence:start -->
[
  {
    "acceptance_id": "acceptance-1b7602a5be2a0cd91195b6cced98ec7cf1cb08135baf4b9351191de4a84f6911",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-625eeba682b2f70cc10a453f08fedb58b248fb353212672ce394fca649902d12",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts",
      "apps/web/src/views/review-view-model.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-8ee856bfb3b5e4619bc1819aba15e1645f52c2ad43e1736eaf1c8875c40da07d",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  }
]
<!-- comet-native:acceptance-evidence:end -->

# Commands and results

- `pnpm test:unit` — 通过：143 个测试文件、1594 条用例全部通过（2026-11-18）。
- `pnpm --filter @kb/web build` — 通过：`vue-tsc --noEmit && vite build` 成功。
- `comet native check review-detail-dedupe-line-comments` — 通过，receipt：`runtime/evidence/check-receipts/78f29255c362d36ef51c7bc1fcaddc5e83c8d0a2927f56e7faea50be0bfdbdc0.json`。

# Skipped checks

- 浏览器端人工走查（逐行评论索引的实际渲染）未执行：当前环境无可用浏览器/headless 会话；模板由 `vue-tsc` 构建期检查与 `review-detail-wiring.spec.ts` 源码断言把守。

# Spec consistency

- `apps/web/src/components/ReviewCommentList.vue`：逐行评论区块只渲染 `path#line`、条数与「在这一行写评论」；嵌套评论正文与 `commentsAt_` 已移除。
- 「AI 意见」区（AI 评论）与「评审建议」区（人工评论，含采纳生成）仍各呈现一次正文。
- 「文件 + 行号 + 正文」表单保留，`parseAnchorInput` 与 `emit('comment')` 接线不变。
- 完整目标规格已更新 `review-detail-ux` 的「逐行评论锚点索引」段落（replace）。

# Known limitations and risks

- 浏览器端视觉未实测（见 Skipped checks）。
- 「逐行评论」索引的条数仍按该锚点下的评论总数统计（含 AI + 人工），仅作定位信息。

# Conclusion

重复正文展示已消除，锚点索引与手输表单保留；单测、web 构建与内置 check 全部通过。结论：pass。
