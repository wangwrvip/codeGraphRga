# tasks: review-list-created-order

- [x] 1.1 TDD 修改 `list()` 排序：在 `apps/api/src/reviews/reviews.service.spec.ts` 新增 `ReviewsService.list` describe，fake `ds.query` 捕获明细 SQL，断言 `ORDER BY r.created_at DESC, r.id DESC`（对现状 revision DESC 必红）；随后把 `apps/api/src/reviews/reviews.service.ts` 明细查询 `ORDER BY` 改为 `r.created_at DESC, r.id DESC`，单测转绿
- [x] 1.2 回归验证：`pnpm test:unit` 全绿；评审面相关 IT 逐文件跑绿（`apps/api/test/reviews-state.int.spec.ts`、`apps/api/test/review-comments.int.spec.ts`、`apps/worker/test/review.int.spec.ts`），失败面与既有基线债逐例对账零扩大
