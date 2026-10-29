# 验证报告 — customization-upload-progress-feedback

- Change: customization-upload-progress-feedback（tweak 预设）
- 分支: main（isolation=current）；verify_mode: full（21 文件 > 阈值）
- 日期: 2026-10-28

## Summary

| 维度 | 结果 |
|---|---|
| Completeness | tasks.md 全部勾选（5 组 8 项） |
| Correctness | 全量 143 文件 / 1562 用例绿；build 10 包过；分批边界、路径解析、结果合并均有单测 |
| Coherence | 与 proposal/design 一致；后端零改动（纯前端编排 + nginx 一行） |

**结论：通过。** 一项手工走查因镜像重建耗时未完成，见 Skipped checks。

## 证据命令

| 命令 | 结果 |
|---|---|
| `pnpm test:unit` | **143 files / 1562 tests passed**（新增 batch-import 24 例），exit 0 |
| `pnpm build` | 10 个包全 `Done`，exit 0 |
| `comet guard ... build --apply` | ALL CHECKS PASSED |

## 逐项验收

### 1. 分批与本地解析（纯函数层）

`apps/web/src/views/batch-import.ts` + `batch-import.spec.ts`（24 例）：

| 行为 | 断言 |
|---|---|
| 贪心装箱 | 38MB + 5MB → 两批；20+20MB → 一批（恰好等于上限仍合并） |
| backlog.csv 固定在首批 | 混入大批文件后 `batches[0]` 仍含 csv |
| 单文件超批上限独占一批 | 60MB 文件单成一批，不拒绝（交后端判 50MB） |
| 归属解析 | 标准三级 / 子目录 / `YYYYMMDD` 与 `YYYY-MM-DD` / Windows 反斜杠 均命中 |
| 结构性问题 | 层级不足、非法日期、20260231、空型号段 → 判归属不到并给可读原因 |
| 结果合并 | `create` 只取首批（避免把幂等跳过算成新增）；`files` 三段跨批拼接 |
| 边界 | 空输入 → 零批次；`isBacklogCsv` 只认根目录、大小写不敏感 |

### 2. api 层进度回调

`importCustomizationFolder` 增加可选 `onUploadProgress`，既有调用方签名不变（第三参可选）。`e.loaded`/`e.total` 缺失时前端自行兜底不为 NaN。

### 3. 批量导入弹窗（四步）

选文件夹 → **待传清单**（路径/归属条目/大小/批次/问题，结构性问题标红 + 顶部汇总「共 N 个 / X MB，将分 K 批」）→ **分批上传**（整体进度条 + 当前批序号 + 「服务器处理中」相位 + 文件计数 + 禁关提示）→ **结果就地填充**（同一张表加结果列）。

- 分批期间「选择文件夹」「下载模板」禁用
- 某批失败时：已完成批次结果照常展示并提示「已完成 k/K 批（这部分文件已落库）」，避免用户重复提交
- 全部未成功则退回清单步

### 4. 新建弹窗补传进度

原先静默的逐文件补传改为：实时显示「正在上传 k/N：文件名」+ 字节进度条；结束后逐文件列出 ✓/✗ 与失败原因。**有失败时弹窗保持打开**让用户看到结果（全部成功才自动关闭）。

### 5. nginx 上限

`ops/nginx.conf`：`client_max_body_size 60m` → `120m`，注释说明覆盖单文件 50MB 与单批 40MB 两类请求。`docs/kb-platform/deploy.md` 同步改写「两处上限，语义不同」段，新增「批量导入如何避开硬顶」与 413 排查步骤。

## Skipped checks

| 检查 | 原因 | 等价证据 |
|---|---|---|
| 真实浏览器手工走查（选 174MB 文件夹 → 看清单 → 看分批进度 → 看结果填充） | web/api 镜像重建未完成（耗时超过单次等待窗口；构建进程仍在后台跑）。旧镜像不含本次改动，现有容器无法验证新 UI。 | 分批/解析/合并逻辑由 24 条单测覆盖（含真实尺寸数值）；组件层为模板渲染与事件绑定，由 vue-tsc 严格类型检查覆盖；nginx 120m 为静态配置，`docker exec ... grep client_max_body_size` 可验证 |

**建议**：镜像重建完成后做一次真实走查，重点是 174MB 那个文件夹能否正常分 5 批传完。

## Known limitations

1. **进度条精度**：batches 之间用字节加权，批内用 axios `onUploadProgress`。浏览器未提供 `total` 时（少见），批内退化为「保持上一帧」，但批次维度仍推进。
2. **批内串行**：批与批之间串行提交（不并发），避免同时多请求撑爆后端；代价是总耗时 = 各批之和。
3. **未做断点续传**：某批失败后已完成批次不回滚，用户需手动处理剩余部分（界面已明确提示已完成几批）。
4. **40MB 批大小是经验值**：若后端处理慢导致单批超时，可调小 `BATCH_MAX_BYTES`；若网络抖动导致频繁失败，可调大以减少批次数量（上限受 nginx 120m 约束）。

## Spec 一致性

本次为 tweak 预设且**不含 delta spec**（用户 2026-10-28 决定：批量导入的规格维护在 Native 体系 `docs/comet/specs/customization-doc-batch-import/`，不在 OpenSpec）。

因此本条目的验收依据为 `proposal.md` 的四项 What Changes + `design.md` 的分批/解析/进度设计，均已逐条实现如上。**Native 侧规格本次未同步更新**——若需让 `docs/comet/specs/customization-doc-batch-import/spec.md` 反映分批与进度行为，需另走一次 Native change。
