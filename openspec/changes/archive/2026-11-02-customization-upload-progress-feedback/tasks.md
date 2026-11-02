# Tasks

## 1. 分批与本地解析（纯函数层）

- [x] 1.1 `apps/web/src/views/batch-import.ts` 新建：`planBatches(files, maxBatchBytes)` 贪心装箱（单超限文件独占一批）+ `parseFolderEntry(relativePath)` 归属解析（层级/日期判定）+ `mergeOutcomes(outcomes)` 合并分批结果（create 取首批，files 拼接）
- [x] 1.2 `batch-import.spec.ts` 单测：分批边界（恰好等于上限/超出/单文件超限独占）、日期两种写法、层级不足与非法日期判为归属不到、合并结果（create 只取首批、files 三段拼接）

## 2. api 层支持进度回调

- [x] 2.1 `apps/web/src/api.ts`：`importCustomizationFolder` 增加可选 `onUploadProgress` 参数（透传 axios config），不改变既有调用方签名兼容性

## 3. 批量导入弹窗（清单 + 进度 + 就地结果）

- [x] 3.1 选完文件夹后进入「清单」步：本地解析展示待传清单表（文件名 / 归属条目 / 大小），结构性问题标红；顶部显示「共 N 个文件 / 共 X MB，将分 K 批提交」
- [x] 3.2 提交时按批循环调用接口，显示整体进度条（已传字节/总字节）+ 当前批百分比；上传期间禁用「选择文件夹」与「下载模板」按钮
- [x] 3.3 完成后同一张清单表就地填充每个文件的成功/跳过/失败与中文原因；建档结果仍以汇总行展示（新建/跳过/失败计数 + 失败行明细）

## 4. 新建弹窗补传进度

- [x] 4.1 `CustomizationFormDialog.vue`：补传循环显示「正在上传 k/N：文件名」，完成后逐文件列出成功/失败；失败仍不阻塞其余文件、不回滚条目

## 5. 部署配置与验证

- [x] 5.1 `ops/nginx.conf`：`client_max_body_size 60m` → `120m`（并更新 deploy.md 的上限联动说明）
- [x] 5.2 全量 `pnpm test:unit` + `pnpm build` 通过（手工走查因镜像重建未完成，等价证据见验证报告 Skipped checks）

## 6. 实测缺陷修复（浏览器真实路径 / 编码 / 日期）

- [x] 6.1 后端统一剥首段文件夹名；`backlog.csv` 判定改「≤2 段且末段名匹配」；前端每批都携带 CSV（后端每批强制校验）
- [x] 6.2 `normalizeMultipartFilename` 路径归一，修复 busboy latin1 解读导致的中文文件夹名/文件名 mojibake
- [x] 6.3 `backlog.csv` 增加 GBK 解码回退（UTF-8 严格优先 → GBK → 双失败提示另存）
- [x] 6.4 CSV 定制日期兼容 `YYYYMMDD` 紧凑格式并归一为 `YYYY-MM-DD`，非法日期仍逐行失败
- [x] 6.5 魔数表改候选列表（doc/xls/ppt 双容器）；下载 `Content-Disposition` 保存名取 basename
- [x] 6.6 上述修复的对应单测（service/controller/upload-http 等）

## 7. 外置白名单与包根 filetypes.txt

- [x] 7.1 内置后缀白名单扩至 30 类（办公/图片/音视频/固件 bin）；系统垃圾文件静默忽略
- [x] 7.2 `KB_DOC_EXT_WHITELIST` 环境变量化：`packages/shared` 解析、`ops/docker-compose.yml` 透传、`deploy.md` 变量表
- [x] 7.3 包根 `filetypes.txt` 追加后缀：逗号/换行分隔、`#` 注释忽略、UTF-8/UTF-16 BOM 兼容、前后端同源过滤；文件本身识别为配置，不进挂载清单、不计文件数
- [x] 7.4 批量导入模板附示例与注释行说明（`batch-template.ts`）
- [x] 7.5 multer fileFilter 放宽到 service 统一判定（避免单个未知后缀整批 400）；前端清单提前剔除白名单外文件并标红

## 8. 子目录保留

- [x] 8.1 `StagedUpload.relPath` + `sanitizeRelPath` 保留子目录结构进 filename；下载保存名取 basename
- [x] 8.2 重名判定按完整相对路径（同目录同名跳过、不同子目录同名共存）
- [x] 8.3 模板与文档同步：`docs/kb-platform/customization-ledger.md`、`docs/kb-platform/deploy.md`

## 9. 范围决策记录

- [x] 9.1 2026-11-02 用户确认：filetypes.txt 及实测修复继续走 tweak（不升级 full、不拆分新 change），proposal/design/tasks 已同步更新
