# Acceptance evidence

<!-- comet-native:acceptance-evidence:start -->
[
  {
    "acceptance_id": "acceptance-5de2824b1bc0a8abdd36e516088a81f074a09f4f2f9b59f72df4eabb38fd9889",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/review-view-model.spec.ts",
      "apps/web/src/views/review-view-model.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-7af66d7f6181daec1f83bc1196a60e16cdbfeb1b062014e7ee69f23cc3f83599",
    "evidence_refs": [
      "apps/web/src/views/ReviewDetailView.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-85a3a8292837a9fe5a5e6fabfe7fe43b72eb43b9d4a06330d671f4f97df6b433",
    "evidence_refs": [
      "apps/api/src/reviews/review-comments.service.ts",
      "apps/api/test/review-comments.int.spec.ts",
      "apps/web/src/views/ReviewDetailView.vue"
    ]
  },
  {
    "acceptance_id": "acceptance-9c7d5dfd2fae11b0480a60ffcdb3ec3b780e97e6073430c9a424f10899e78d93",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/components/ReviewFilesPanel.vue",
      "apps/web/src/views/ReviewDetailView.vue"
    ]
  },
  {
    "acceptance_id": "acceptance-b115be95d04c8b97b108b64283f184bdcd4260e84d441af1f24f34bc907fdea6",
    "evidence_refs": [
      "apps/web/src/components/ReviewCommentList.vue",
      "apps/web/src/views/ReviewDetailView.vue",
      "apps/web/src/views/review-view-model.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-dc7077703d1c89f8235ec131e9645bee08b27311395cd982865d50221670b0df",
    "evidence_refs": [
      "apps/api/src/reviews/review-comments.service.ts",
      "apps/api/src/reviews/reviews.controller.ts",
      "apps/api/test/review-comments.int.spec.ts",
      "apps/web/src/components/ReviewCommentList.vue"
    ]
  }
]
<!-- comet-native:acceptance-evidence:end -->

# Commands and results

- `pnpm test:unit` — 通过：143 个测试文件、1593 条用例全部通过（2026-11-18）。
- `pnpm --filter @kb/web build` — 通过：`vue-tsc --noEmit && vite build` 成功。
- `pnpm --filter @kb/api build` — 通过：`nest build` 成功。
- `KB_IT=1 npx vitest run apps/api/test/review-comments.int.spec.ts --no-file-parallelism` — 24/25 通过。本 change 新增的「详情提交信息」「commits 缺行降级」「PATCH 编辑」「DELETE 删除」用例全部通过；唯一失败为既有的 `GET /reviews/:id/diff` 期望 200、实际 202（当前 diff 存取走 commit-diffs 队列，测试环境没有 worker 预热缓存）。
- `comet native check review-detail-ux-improvements` — 通过，receipt：`runtime/evidence/check-receipts/0972b70c9bbae262ab7e9a3200eb7d5c66a6a18e1c6905a2ca6700370bf00a63.json`。

# Skipped checks

- 浏览器端人工走查（行尾「＋」悬停、内联编辑器、底部表态条、等级下拉的视觉表现）未执行：当前环境没有可用的浏览器/headless 会话。组件模板由 `vue-tsc` 构建期检查与 `review-detail-wiring.spec.ts` / `project-browse-wiring.spec.ts` 源码断言把守。
- 全量 `pnpm test:int` 未作为验收依据：在共享 `kb_test` 上运行 45 个集成文件时，既有迁移类用例会因数据库状态互相影响而失败；本 change 只运行并记录评审相关的单个集成文件。

# Spec consistency

- 页面结构：`apps/web/src/views/ReviewDetailView.vue` 底部表态条（通过/驳回 + 不可表态原因）与提交信息卡片。
- 行级评审建议：`apps/web/src/components/DiffViewer.vue` 行尾「＋」与行内编辑器；`ReviewFilesPanel.vue` 透传；`ReviewDetailView.vue` 落库后刷新列表。
- 评论编辑 / 删除：`apps/api/src/reviews/review-comments.service.ts` 与 `reviews.controller.ts` 的 PATCH/DELETE、作者本人与终态冻结规则；`ReviewCommentList.vue` 的编辑/删除入口。
- AI 意见处理：`ReviewCommentList.vue` 的采纳/忽略；`review-view-model.ts` 的 `adoptedCommentBody` / `isAiCommentAdopted`。
- 等级过滤：`review-view-model.ts` 的 `visibleAiComments`（>= 语义）与 `ReviewCommentList.vue` 的下拉、计数。
- 提交信息：`review-comments.service.ts` 的 `ReviewCommitView` 与 detail 查询；前端 `ReviewDetailView.vue` 的「暂无提交信息」降级。

# Known limitations and risks

- 浏览器端视觉未实测（见 Skipped checks）；布局类修改依赖构建期类型检查与源码接线断言。
- 既有集成用例 `GET /reviews/:id/diff` 在当前 HEAD 上返回 202（diff 已改为队列 + worker 落库），与本 change 无关；本 change 未修改 `apps/api/src/history/*`。
- 采纳超长 AI 正文（超过 4000 字符）时按服务端上限截断并补省略号；「已采纳」判定使用同一函数，刷新后仍成立。
- 「忽略」仅当前页面内存态（D5），刷新后 AI 意见重新出现。
- 评论编辑保存失败后内联编辑框已收起，需要重新进入编辑；行级新增失败会保留输入。
- 评审终态后仍可按既有行为新增评论；本 change 只冻结编辑与删除。

# Conclusion

5 项改造均已实现，6 个验收项均有代码与测试证据；单测、web 构建、api 构建与内置 check 全部通过。结论：pass。既有 `GET /reviews/:id/diff` 集成用例失败与缺失浏览器走查已如实记录，均不属于本 change 引入的问题。
