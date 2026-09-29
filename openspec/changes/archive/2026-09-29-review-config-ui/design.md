# Design: review-config-ui

## 实现说明（简短）

### 交互形态：draft + 保存按钮（对齐管理卡既有范式）

管理卡里 AI 初审 / 可访问用户 / 评审人名单 / 路由规则全部是「本地编辑副本 + 保存按钮」范式。
「自动评审」块沿用同一范式（而非切换即存）：`el-switch` 与两个时限输入绑定本地 draft，
点保存才 PATCH——一张卡内交互模型保持一致，且天然规避 5s 轮询覆盖问题（服务端值只在保存
成功后才回来）。

### 配置块结构（插入点：管理卡内「评审人设置」块之前）

```
自动评审
[开关] 评审时限(小时) [数字输入] 升级时限(小时) [数字输入] [保存]
提示：开启后新提交自动建评审并按路由/默认名单指派；已有提交不追溯，可在历史页手动加入。
     时限留空用默认（升级时限留空时与评审时限相同）。
```

- 草稿初始化：`watch(p)` + init-once 标志（逐字复用 `aiCfg` 的防轮询覆盖模式）
- 保存：`updateProjectReviewConfig(id, { autoReview, reviewTimeoutHours, reviewEscalateHours })`
  → `PATCH /admin/projects/:id`；成功 `ElMessage.success`，失败 `ElMessage.error`（同 saveAiCfg）
- 时限语义：`el-input-number` 清空 → v-model 为 `null` → PATCH `null` = 清除项目级覆盖、
  回落全局默认；升级时限 null 时后端语义为「与评审时限相同」（`ensureTimeoutJobs` 现状）
- 可见性：整卡 `v-if="canManage"` 门控（admin ∨ 项目管理员），与后端字段分级一致

### api.ts helper

```ts
export function updateProjectReviewConfig(
  projectId: number,
  body: { autoReview?: boolean; reviewTimeoutHours?: number | null; reviewEscalateHours?: number | null },
): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, body).then((r) => r.data);
}
```

（镜像 `updateProjectAiConfig`；类型已在 `@kb/shared` ProjectViewDto 全部声明，无类型改动。）

### 测试

- `project-entry-wiring.spec.ts`：断言新块存在——`自动评审` 标题、`el-switch` 绑定
  `rvCfg.autoReview`、两个时限输入绑定 `rvCfg.reviewTimeoutHours`/`rvCfg.reviewEscalateHours`、
  保存调 `updateProjectReviewConfig`
- 定向 spec + 全量 `pnpm test:unit` + `pnpm --filter @kb/web build`

## 边界与不做

- 不做切换即存、不做 dirty 禁用（对齐 aiCfg 最近范式，最小 diff）
- 不改后端、不改路由、不动其他视图；`hookToken`/`watchIntervalSec`/`quietHours` 不在本Change范围
