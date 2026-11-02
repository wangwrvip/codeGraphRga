# 验证报告 — customization-upload-progress-feedback（复验）

- Change: `customization-upload-progress-feedback`（tweak 预设，`classic_profile: tweak`）
- 分支: `main`（isolation=current）；verify_mode: **full**（24 tasks / 42 文件，超阈值）
- 日期: 2026-11-02（上一版 2026-10-28 报告已被本轮复验取代）
- 触发原因: 上次 `verify_result: fail`（真实路径缺陷）；之后 build 期间新增 filetypes.txt 白名单与多项实测修复，经用户 2026-11-02 确认纳入本 change，需重新验证。

## Summary

| 维度 | 结果 |
|---|---|
| Completeness | 24/24 任务勾选；proposal 原目标与「范围扩充」条目逐条有实现 |
| Correctness | 全量 143 文件 / 1577 用例通过；10 个包 build 通过；`openspec validate` 通过 |
| Coherence | 实现与 design.md 一致（分批、进度、白名单解析、子目录、CSV 兼容）；Design Doc 与 delta spec 按 tweak 预设不适用 |

**结论：通过。**

## 证据命令（本轮实际执行）

| 命令 | 结果 |
|---|---|
| `pnpm test:unit` | **143 files / 1577 tests passed**，exit 0（较上次 +15 例） |
| `pnpm build` | 10 个包全 `Done`，exit 0 |
| `openspec validate customization-upload-progress-feedback` | `Change ... is valid`（`skip_specs` 生效） |
| `comet state scale` | recommendation=full，selected=full |
| `comet guard ... build --apply` | 14 项全 PASS，phase → verify |

## 逐项验收

### A. 原 proposal 目标

| 目标 | 实现证据 |
|---|---|
| 前端自动分批（≤40MB，单超限独占） | `apps/web/src/views/batch-import.ts:122 planBatches`；`batch-import.spec.ts` 26 例覆盖边界 |
| nginx 120m | `ops/nginx.conf:86 client_max_body_size 120m` |
| 待传清单（归属/问题标红/汇总） | `CustomizationBatchImportDialog.vue` `step === 'review'` 分支 |
| 分批进度（整体 + 当前批） | 同组件 `step === 'uploading'`；`api.ts:596` `onUploadProgress` |
| 结果就地填充 | 同组件 `step === 'result'`，清单表加结果列 |
| 新建弹窗逐文件补传进度 | `CustomizationFormDialog.vue` 补传循环改造 |
| 合并结果（create 取首批） | `batch-import.ts:222 mergeOutcomes` |

### B. 范围扩充（2026-10-28 实测后新增）

| 条目 | 实现证据 |
|---|---|
| 后端剥首段 + CSV 判定 ≤2 段末段名 + 每批带 CSV | `customizations.controller.ts` `isRootBacklog`；`CustomizationBatchImportDialog.vue` 每批附 CSV |
| 路径归一（中文 mojibake） | `normalizeMultipartFilename`（`doc-upload-http.ts`）在 controller 报告路径与 item.path 使用 |
| 子目录保留 | `doc-storage.service.ts:65 sanitizeRelPath`；`customizations.service.ts:517/679` 使用 `relPath` |
| 重名按完整相对路径 | `customizations.service.ts` `docNameExists(cid, relStaged)` |
| 白名单环境变量化 + 30 后缀 | `packages/shared/src/customizations.ts:13` 内置 30 后缀；`:50 resolveDocExtWhitelist` |
| 包根 filetypes.txt 追加后缀 | `customizations.controller.ts:146-179`（BOM/UTF-16、`#` 注释、只认根）；`customizations.service.ts` 跳过该文件 |
| fileFilter 放宽到 service 判定 | `doc-batch-http.ts` 放宽；`precheckUpload` 统一判定并给可读错误 |
| 前端标注白名单外/系统垃圾 | `batch-import.ts:97 isAllowedExt`、`:106 isSystemJunk` |
| CSV GBK 回退 | `customizations.controller.ts readCsvRows`（UTF-8 strict → GBK → 双失败提示） |
| CSV 日期兼容 YYYYMMDD | `customizations.service.ts:1006` 日期归一；单测覆盖 `20201202` 与非法 `20201232` |
| 魔数候选列表 / 下载名 basename | `doc-storage.service.ts` 候选列表；controller `Content-Disposition` 取 `split('/').pop()` |
| 模板与文档同步 | `batch-template.ts`；`docs/kb-platform/{deploy,customization-ledger}.md` |

## 跳过的检查与理由

| 检查 | 状态 | 理由 / 等价证据 |
|---|---|---|
| Design Doc 一致性 | 跳过 | tweak 预设不生成 Design Doc（`design_doc: null`），以 `design.md` 为准 |
| delta spec 场景覆盖 | 跳过 | 用户 2026-10-28 决定规格维护在 Native `docs/comet/specs/customization-doc-batch-import/`；`.openspec.yaml` 已声明 `skip_specs: true`，`openspec validate` 通过 |
| 自动代码审查 | 跳过 | `review_mode: off`（tweak 默认，改动以单测 + 类型检查覆盖） |
| 真实浏览器手工走查（遍历 174MB 文件夹） | 未重复执行 | 需重建 web/api 镜像；本轮等价证据为全量单测（含真实尺寸数值）、`vue-tsc` 类型检查与 build。建议镜像重建后补一次端到端走查 |

## 非阻塞观察

- `tasks.md` 1.1 写作 `parseFolderEntry`，实际函数名为 `parseEntry`（`apps/web/src/views/batch-import.ts:46`）。仅文档命名差异，不影响行为。
- `filetypes.txt` 的追加白名单只对**批量导入**路径生效；单文件上传仍只认环境变量/内置默认（与设计一致）。

## 已知限制（沿用）

1. 批与批串行提交，总耗时为各批之和；未做断点续传。
2. `BATCH_MAX_BYTES=40MB` 为经验值，可调；上限受 nginx 120m 约束。
3. 系统垃圾文件在前端静默忽略（不进批次），后端未重复判定。
