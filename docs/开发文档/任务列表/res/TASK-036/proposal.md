# Proposal: 上传反馈与分批提交

## Why

文件夹批量导入上线后暴露三个可用性问题：

1. **413 撞墙**：用户选 174MB 文件夹，被 nginx `client_max_body_size 60m` 整批拒绝（2026-10-28 实测日志 `182688280 bytes`）。单文件 50MB 限制挡不住这种情况——它限的是单文件，不是总量。
2. **不知道传到哪了**：批量导入只有一行「提交中…」，没有进度、没有逐文件状态；新建弹窗的自动补传更是完全静默，失败才给一条汇总。
3. **提交前看不见要传什么**：选完文件夹直接上传，放错目录的文件要等结果报告才知道。

## What Changes

- **前端自动分批**：选中的文件按累计字节数切成若干批（每批 ≤ 40MB，留出 multipart 余量），逐批调用既有 `import-folder` 接口，本地合并各批结果为一张总报告。用户无需关心大小。接口契约不变（分批纯前端编排）。
- **nginx 上限提高**：`client_max_body_size` 60m → 120m，为单批 40MB 留足余量（也覆盖单文件上传的 50MB）。
- **待传清单（提交前）**：选完文件夹在浏览器本地解析相对路径，展示待传清单表：文件名 / 归属条目（定制号｜型号｜日期）/ 大小；归属不到的（目录层级不对、日期非法）当场标红，并显示「共 N 个文件 / 共 X MB，将分 K 批提交」。
- **上传进度**：分批提交时显示整体进度条（第 k/K 批）+ 当前批的上传百分比（axios `onUploadProgress`），上传期间禁用按钮。
- **结果就地填充**：提交完成后，同一张清单表原地填充每个文件的成功/跳过/失败与中文原因（替代当前的独立结果面板）。
- **新建弹窗补传进度**：把静默的逐个补传改成实时显示「正在上传 3/8：需求.docx」+ 逐文件结果。

## 范围扩充（2026-10-28 实测后修订；2026-11-02 用户决定继续走 tweak）

原 proposal 假设「后端零改动」，实测走查否定了这个假设：真实浏览器相对路径、编码与文件类型白名单都会让批量导入整批失败。以下改动已实施并纳入本 change（用户确认继续 tweak，不升级 full）：

- **真实路径形态修复**：HTTP multipart 路径总带首段文件夹名，后端统一剥首段（与前端解析同口径）；`backlog.csv` 判定改为「≤2 段且末段名匹配」，每批都必须携带 CSV。
- **报告路径归一**：`normalizeMultipartFilename` 处理 busboy latin1 解读导致的中文文件夹名/文件名 mojibake。
- **子目录保留**：日期目录下的相对子路径（如 `水文版本/说明.txt`）进入文档 filename，列表天然分组；下载保存名取 basename。重名判定按完整相对路径（同目录同名跳过、不同子目录同名共存）。
- **后缀白名单环境变量化**：新增 `KB_DOC_EXT_WHITELIST`（含合法后缀的放宽/收紧），内置默认扩至 30 类（办公、图片、音视频、固件 bin 等）；系统垃圾文件静默忽略。
- **包根 `filetypes.txt`**：用户可在包根声明**追加**后缀（逗号/换行分隔，`#` 注释行忽略，兼容 UTF-8/UTF-16 BOM），白名单 = 环境变量/内置默认 ∪ 文件声明；`filetypes.txt` 本身识别为配置文件，不进挂载清单、不计文件数。前端模板附示例与注释。
- **CSV 兼容性**：`backlog.csv` 增加 GBK 解码回退；定制日期兼容 `YYYYMMDD` 紧凑格式并归一为 `YYYY-MM-DD`。
- **模板与文档**：批量导入模板说明更新（子目录保留、日期兼容、白名单可配）；`docs/kb-platform/deploy.md` 与 `customization-ledger.md` 同步。

## Impact

- **影响 capability**：`customization-docs`（文件夹批量导入的用户可见行为扩充分批、进度、白名单与子目录语义）
- **前端**：`apps/web/src/components/CustomizationBatchImportDialog.vue`、`CustomizationFormDialog.vue`、`CustomizationDocsSection.vue`、`apps/web/src/api.ts`、`apps/web/src/views/{batch-import,batch-template,doc-file}.ts`（含单测）
- **后端**：`apps/api/src/customizations/{controller,service,doc-batch-http,doc-upload-http,doc-storage.service}.ts`，新增 `doc-accept.controller.ts`；`packages/shared/src/customizations.ts` 白名单解析
- **部署配置**：`ops/nginx.conf`、`ops/docker-compose.yml`（`KB_DOC_EXT_WHITELIST` 透传）、`docs/kb-platform/{deploy,customization-ledger}.md`
- **不改**：`import-folder` 接口路由与请求字段契约、数据库 schema、单文件 50MB 限制、每条目 20 个配额、500 文件总上限

## 非目标

- 不做后端批量接口的语义变更（分批纯前端编排）
- 不做断点续传、不做失败自动重试
- 不做服务端推送式进度（SSE/WebSocket）
- 不改变 500 文件总上限
