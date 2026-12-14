# Acceptance evidence

<!-- comet-native:acceptance-evidence:start -->
[
  {
    "acceptance_id": "acceptance-0679563b25e3437b323008ec1c2da9bc7dc4ef1a2f65993ae820c98b4de7f163",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/CommitDiffView.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-07e8e5143b3c8bfe60916f72292db811fa7560a4f5eb646a311b29418d265a45",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/ReviewDetailView.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-28e09575fe25e79e152c77dd023cb1203ba44a736be69e7edf26f4cc9962c128",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/review-view-model.spec.ts",
      "apps/web/src/views/review-view-model.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-3ce97fae0ddaf60893ad08d28bfa07d62c55dcd0f2a9fe2bf2e40b8d348ed667",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-4ef956b698fbead74404e087f81495e16dd4ce844a24bbec966310481e9cb474",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/components/ReviewFilesPanel.vue",
      "apps/web/src/views/ReviewDetailView.vue"
    ]
  },
  {
    "acceptance_id": "acceptance-5425afe43ffc039f0e53349d6657774e5c4bf8133ff11d2a4304aae0c03f061a",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/ReviewDetailView.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-85230219013e29bbe4a9a6574c554d636d7f3533dc5717165b601c3cd014f0ed",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/ReviewDetailView.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-d9e2e9047207022949170790cd9a031a8f67ccc0086a7372aa9fd06ba8c56f0e",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/review-view-model.spec.ts",
      "apps/web/src/views/review-view-model.ts"
    ]
  }
]
<!-- comet-native:acceptance-evidence:end -->

# Commands and results

- `npx vitest run apps/web/src/views/review-detail-wiring.spec.ts apps/web/src/utils/diff-rows.spec.ts apps/web/src/views/review-view-model.spec.ts` — 通过：3 个文件、97 条用例全部通过（2026-11-18）。
- `pnpm test:unit` — 通过：143 个测试文件、1603 条用例全部通过（2026-11-18）。
- `pnpm --filter @kb/web build` — 通过：`vue-tsc --noEmit && vite build` 成功，产物 chunk `index-DYFIeJcy.js`。
- `comet native check review-detail-inline-comments` — 通过，receipt：`runtime/evidence/check-receipts/7614d1471d4807424e91754fa84efce7639b0ae167e84d6e280fd2028688eea0.json`。

# Skipped checks

- 浏览器端人工走查（行内区块的实际间距、编辑框交互、删除确认框）未执行：当前环境无可用浏览器/headless 会话。行内渲染与操作链路由 `review-detail-wiring.spec.ts` 源码断言与 `review-view-model.spec.ts` 纯函数用例把守；本机 Docker 栈更新后可在浏览器实测。
- 服务端集成测试未在本轮重跑：本 change 未改动 api 代码（编辑/删除接口为既有能力，权限与终态规则不变），沿用的接口单测已随全量 `pnpm test:unit` 通过。

# Spec consistency

- `apps/web/src/views/review-view-model.ts`：新增 `anchorKey(path, line)` 与 `commentsByAnchor(comments)`，跳过 `path`/`line` 为 null 的整体评论；分组结果供 DiffViewer 按行取用，不做逐行线性扫描。
- `apps/web/src/views/ReviewDetailView.vue`：持有 `aiFilter` / `aiIgnored`（原在评论列表内部），`inlineComments` 计算「全部人工 + 当前可见 AI」并同时传给面板与 AI 意见区；`updateInlineComment`、`removeComment` 返回布尔值，删除沿用二次确认。
- `apps/web/src/components/ReviewCommentList.vue`：`aiFilter` / `ignoredIds` 改为 props，过滤与忽略改为 `ai-filter-change` / `ignore` 事件；组件内不再持有这两个 ref，AI 意见区与行内可见集合因此单一来源。
- `apps/web/src/components/ReviewFilesPanel.vue`：将 `comments` / `myId` / `reviewStatus` / `updateComment` / `removeComment` 原样透传给 `DiffViewer`；不传时行为不变。
- `apps/web/src/components/DiffViewer.vue`：带 `lnAdd` 的行若有评论，在行下方渲染 `.inline-comments`：人工条目显示作者、时间、正文，AI 条目显示「AI 生成（引擎名）」标签；`canInlineEdit`（作者本人 + 非终态）显示「编辑/删除」，他人见「评论这一行」；无评论行不渲染任何区块，行结构与行高不变。历史 diff 页（`CommitDiffView.vue`）不传这些 props，行为逐字不变。
- 评论正文按原样 `pre` 展示，不改写、不截断（服务端 4000 字符上限不变）。

# Known limitations and risks

- 行内「编辑/删除」只对人工评论开放；AI 意见在行内只读（AI 本身不可改写，采纳入口仍在底部 AI 意见区）。
- 行内「评论这一行」对任何能打开评审页的用户显示；服务端未对「评论」设角色闸门，若日后收紧权限，前端显隐需同步（服务端仍是权威）。
- 删除确认框由详情页复用 `ElMessageBox.confirm`；行内删除按钮在等待确认期间禁用，避免连点。
- 内联区块会增加有评论行的行高；无评论行不受影响（行内渲染由 `commentsFor(...).length` 门控）。
- 浏览器端实际观感（间距、长正文换行）未人工走查，见 Skipped checks。

# Conclusion

diff 行内展示人工 + 当前可见 AI 评论、作者行内编辑/删除、其他可访问人员行内新增评论、AI 过滤/忽略状态与 AI 意见区同步，均已实现并有 1603 条单测、`vue-tsc`/`vite build` 与内置 check 证据。结论：pass。
