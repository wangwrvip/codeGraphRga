# 任务

- [x] 1. `packages/shared` 词汇表与纯函数：`AI_STATES` 扩展 `'partial'`；分组装箱纯函数（路径排序贪心、单批预算、批数上限、未覆盖集合）+ 单测（含同目录同批、单文件超预算截断标注、达上限、不超阈值单批）
- [x] 2. worker 编排层分批：`ai-review.processor.ts` 超阈值走分批循环（影响面/检索按文件切片跟随）、合并 findings 落库、部分失败 `partial` 语义（成功批照常落库+失败批次标注）、全部失败维持 `unavailable` + 既有告警/审计口径适配 + 单测
- [x] 3. 批次元数据落库与 api 回传：落点选型实施（reviews jsonb 列或合成信息行，design 阶段定）、api 视图/DTO 增加批次摘要字段（批数、成功/失败、未覆盖文件）
- [x] 4. web 评审页提示：列表 `AI_STATE_LABELS` 加 `partial` 标签；详情页 AI 区提示条「分 N 批评审/未覆盖 X 文件」
- [ ] 5. 配置面：批数上限 `.env` 变量（含默认值与非法回退）+ compose appenv 白名单追加 + `deploy.md` 变量表登记；单批阈值口径按 design 定案落地（复用 `KB_AI_DIFF_BUDGET` 语义升级或新变量）
- [ ] 6. 文档口径：`ai-engine-setup.md` §三预算语义与 §7 大提交限制改写（截断→分批、E2BIG 表述同步）、`review-workflow-guide.md` §七 partial/未覆盖口径
- [ ] 7. 回归验证：`pnpm -r build` + `pnpm test:unit` 全绿；用真实大提交（r4161 量级）在 dev 验证分批链路与页面提示
