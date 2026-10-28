# Tasks

## 1. 分批与本地解析（纯函数层）

- [ ] 1.1 `apps/web/src/views/batch-import.ts` 新建：`planBatches(files, maxBatchBytes)` 贪心装箱（backlog.csv 固定入首批、单超限文件独占一批）+ `parseFolderEntry(relativePath)` 归属解析（层级/日期判定）+ `mergeOutcomes(outcomes)` 合并分批结果（create 取首批，files 拼接）
- [ ] 1.2 `batch-import.spec.ts` 单测：分批边界（恰好等于上限/超出/单文件超限独占）、backlog.csv 入首批、日期两种写法、层级不足与非法日期判为归属不到、合并结果（create 只取首批、files 三段拼接）

## 2. api 层支持进度回调

- [ ] 2.1 `apps/web/src/api.ts`：`importCustomizationFolder` 增加可选 `onUploadProgress` 参数（透传 axios config），不改变既有调用方签名兼容性

## 3. 批量导入弹窗（清单 + 进度 + 就地结果）

- [ ] 3.1 选完文件夹后进入「清单」步：本地解析展示待传清单表（文件名 / 归属条目 / 大小），结构性问题标红；顶部显示「共 N 个文件 / 共 X MB，将分 K 批提交」
- [ ] 3.2 提交时按批循环调用接口，显示整体进度条（已传字节/总字节）+ 当前批百分比；上传期间禁用「选择文件夹」与「下载模板」按钮
- [ ] 3.3 完成后同一张清单表就地填充每个文件的成功/跳过/失败与中文原因；建档结果仍以汇总行展示（新建/跳过/失败计数 + 失败行明细）

## 4. 新建弹窗补传进度

- [ ] 4.1 `CustomizationFormDialog.vue`：补传循环显示「正在上传 k/N：文件名」，完成后逐文件列出成功/失败；失败仍不阻塞其余文件、不回滚条目

## 5. 部署配置与验证

- [ ] 5.1 `ops/nginx.conf`：`client_max_body_size 60m` → `120m`（并更新 deploy.md 的上限联动说明）
- [ ] 5.2 全量 `pnpm test:unit` + `pnpm build` 通过；手工走查（选大文件夹 → 看清单 → 看分批进度 → 看结果填充）
