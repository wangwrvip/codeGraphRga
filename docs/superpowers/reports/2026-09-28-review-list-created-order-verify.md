# 验证报告：review-list-created-order

- change：review-list-created-order（tweak 预设，zh-CN）
- 验证模式：**full**（tweak 含 delta spec 显式置 full；`comet state scale` 自判亦为 full——变更文件 15，其中 12 为 change 脚手架/状态文件，实现面 2 文件 + delta 1 文件）
- base：36250c2（multi-reviewer-consensus 归档提交）→ HEAD ab4ab7e（2 commits：2af305a 实现 + ab4ab7e 勾选）
- 验证时间：2026-09-28；verify_failures=0

## Summary

| 维度 | 状态 |
| --- | --- |
| Completeness（完整性） | 2/2 任务全勾；delta「评审列表排序」requirement 两场景有实现+测试证据 |
| Correctness（正确性） | TDD 红→绿闭环；真库实查新旧口径顺序对比符合预期 |
| Coherence（一致性） | 实现与 design.md 决策逐条对齐；build 期零 spec 改动 |

**结论：全项 PASS，可进入归档。**

## 七项检查（full 模式）

### 1. tasks.md 全部任务已完成 ✓
`openspec/changes/review-list-created-order/tasks.md`：2/2 为 `- [x]`（1.1 TDD 排序修改、1.2 回归验证），零未勾选项。

### 2. 实现符合 design.md 高层设计 ✓
| 决策 | 实现证据 |
| --- | --- |
| 单点 SQL：`ORDER BY r.created_at DESC, r.id DESC` | reviews.service.ts:220（原 `r.revision DESC, r.id DESC`） |
| 方向 DESC（最新在前，与既有直觉一致） | 同上 |
| `id DESC` 稳定 tiebreaker 保留 | 同上 |
| COUNT 查询不动 | `SELECT count(*)` 分支零 diff（单测第 2 例钉 total=41 透出） |
| `created_at` 已在 SELECT 列 | `r.created_at` 原有查询列，零额外 IO |
| 不加索引（性能项独立） | 无迁移/无 DDL |
| 文档不动（spec 即契约） | docs/ 零改动 |
| web 零改动 | apps/web/ 零 diff |

### 3. 实现符合 Design Doc ✓（tweak 适配）
tweak 预设跳过 Superpowers Design Doc（无 `docs/superpowers/specs/` 产物）；`design.md`（OpenSpec artifact）即实现说明，第 2 项已逐条对齐。

### 4. 能力规格场景全部通过 ✓
**delta `code-review-workflow` ADDED「评审列表排序」两场景**：
- **跨项目混排按创建时间**：排序键 `created_at` 全局可比（与项目无关）；单测第 3 例用跨项目两行（低 revision 创建晚者在前）钉「items 按 SQL 返回序原样透出、服务层不重排」；真库实查（下表）证实修订号与创建时间倒挂的行按创建时间正确排序。
- **同刻并列稳定分页**：单测第 1 例钉 SQL 文本含 `ORDER BY r.created_at DESC, r.id DESC`——`id` 全序保证并列时分页稳定。

### 5. proposal.md 目标已满足 ✓
排序口径变更交付（revision → created_at）；过滤/分页语义不变（单测第 2 例钉 LIMIT/OFFSET 尾参位与 total 透出）；web 零改动兑现。

### 6. delta spec 与 design 无矛盾 ✓
`git log 36250c2..HEAD -- openspec/changes/review-list-created-order/specs/` 仅 2af305a 一笔（open 阶段创建随实现同笔提交），build 期零 spec 增量修改，无漂移检测面；delta 与 design.md 措辞逐字一致（created_at DESC + id DESC）。

### 7. 关联设计文档可定位 ✓（tweak 适配）
无 Design Doc 属 tweak 预设预期形态；`design.md` 存在且非空（2026-09-28）。

## 验证证据（本 session 实跑）

| 命令 | 结果 |
| --- | --- |
| `pnpm exec vitest run apps/api/src/reviews/reviews.service.spec.ts` | **12/12 全绿**（既有 9 + 新增 3：排序口径/分页参数位/映射顺序；改前 RED 1 失败 → 改后 GREEN，红绿闭环） |
| `pnpm test:unit` | **1106/1106 全绿**（109 文件，1103 基线 + 3 新增，exit 0） |
| 评审面 IT 三文件（`KB_IT=1 … --no-file-parallelism`） | reviews-state / review.int / review-comments：**52/53**——唯一失败 `GET /reviews/:id/diff 返回真实解析后的 DiffFile[]`「expected 202 to be 200」，与 multi-reviewer-consensus verify 报告基线债 **review-comments×1 同例签名逐字一致**，零扩大 |
| 全仓构建（build guard 内实跑） | `pnpm -r build` 全绿（10/11 项目，含 web vue-tsc+vite） |
| 真库实查（dev kb，127.0.0.1:5433） | 见下表 |
| `git log --oneline 36250c2..HEAD` | 2 commits（2af305a task 1.1 / ab4ab7e task 1.2），均含 task 后缀与 Co-Authored-By |

### 真库新旧口径对比（reviews 现存数据前 8 行）

旧口径 `ORDER BY revision DESC`（用户报告的乱序）——created 列完全乱序：

```
id | rev  | created
 8 | 4161 | 09-21 06:25
 7 | 4156 | 09-21 04:25
 1 | 4155 | 09-18 20:15   ← 创建最早却排第 3
 3 | 4152 | 09-18 20:37
 9 | 4150 | 09-22 07:09
10 | 4134 | 09-22 07:14
14 | 4133 | 09-23 00:38
12 | 4132 | 09-22 09:38
```

新口径 `ORDER BY created_at DESC, id DESC`（实现后）——严格时间倒序：

```
id | rev  | created
24 | 4099 | 09-28 00:25
23 | 4093 | 09-28 00:11
22 | 4061 | 09-28 00:02   ← 修订号低于 21 却创建更晚，正确排在前
21 | 4094 | 09-24 08:04
20 | 4129 | 09-24 00:25
19 | 4095 | 09-23 03:06
18 | 4071 | 09-23 01:03
17 | 4072 | 09-23 01:03
```

id=22（r4061）/ id=21（r4094）是修订号与创建时间倒挂的实例：旧口径 22 排在 21 之后，新口径正确在前。

## 代码审查

review_mode 沿用 tweak 默认（未显式设置 → off）：改动面为单行 SQL 排序键替换 + 纯增量测试文件，无控制流/权限/数据面变更，正确性由红绿闭环与真库对比钉死；无自动代码审查必要，跳过理由记录于此。

## 延后清单

1. `created_at DESC, id DESC` 复合索引：当前量级无必要；若评审量增长致列表变慢，作为独立性能项处理（design 决策 5 已记）。

## 最终评估

无 CRITICAL/WARNING 阻断项；七项全 PASS。**Ready for archive。**
