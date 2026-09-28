# design: review-list-created-order

## 方案

单点 SQL 修改：`apps/api/src/reviews/reviews.service.ts` `list()` 明细查询

```sql
-- 现状
ORDER BY r.revision DESC, r.id DESC
-- 改为
ORDER BY r.created_at DESC, r.id DESC
```

### 决策

1. **方向取 DESC（最新在前）**：与现状 revision DESC 的「新的在前」直觉一致，也是站内通知列表等既有列表的口径；用户表述「按创建时间排序」未指明方向，倒序是评审待办的惯例读法。
2. **`id DESC` tiebreaker 保留**：`created_at` 同刻并列（事务时间戳精度内）时仍需稳定分页序；id 单调递增可作全序 tiebreaker。
3. **COUNT 查询不动**：`total` 只算过滤后总数，与排序无关。
4. **`created_at` 查询列已在 SELECT 中**（`r.created_at` 本就透出为 `createdAt` 字段），无额外 IO。
5. **不加索引**：dev/当前量级全表排序可忽略；若后续列表变大，`(created_at DESC, id DESC)` 索引属独立性能项，不在本次范围。
6. **文档不动**：`docs/kb-platform/review-workflow-guide.md` 现无列表排序口径表述，delta spec 即契约来源，避免为一句口径扩文档面。
7. **web 零改动**：`ReviewListView` 直接按 `items` 顺序渲染。

### 测试策略

- 单测（`reviews.service.spec.ts` 新增 describe）：fake `ds.query` 捕获明细 SQL 文本，断言 `ORDER BY r.created_at DESC, r.id DESC`——先对现状（revision DESC）必红，改后转绿；同时断言 COUNT 查询与 LIMIT/OFFSET 参数不受影响。
- 回归：全量单测 + 评审面相关 IT（`reviews-state.int.spec.ts` 等）。
