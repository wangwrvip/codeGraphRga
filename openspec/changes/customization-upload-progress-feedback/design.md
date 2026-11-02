# Design

## 分批策略

前端按「累计字节 ≤ 40MB」贪心装箱：

```
files: [8MB, 30MB, 5MB, 12MB, 40MB, 3MB]
  → 批1: [8, 30]        共 38MB
  → 批2: [5, 12]        共 17MB（下一个 40MB 会超）
  → 批3: [40]
  → 批4: [3]
```

- 单文件就超 40MB 的，**独占一批**（它的 50MB 上限由后端 multer 拦，前端不预先拒绝，让后端给标准中文错）
- `backlog.csv` **每批都携带**（后端对每批强制校验 CSV；只给首批带会让后续批次全部 400），建档结果合并时仍只取第一批
- 批次内文件顺序不影响语义（后端按路径独立匹配）

## 为什么是纯前端分批

后端 `import-folder` 已经是「部分成功 + 逐文件独立」语义，天然支持多次调用。前端合并结果时：

- `create`（建档）只取**第一批**的结果（后续批次重复提交同一个 backlog.csv 会全部 skipped，合并时应以第一批为准，避免把幂等跳过算成新增的跳过数）
- `files` 三段数组直接拼接

## nginx 上限

40MB/批 + multipart 边界与头部开销 → 120m 上限有 3 倍余量。同时覆盖单文件上传（50MB + 余量）。

## 本地解析（待传清单）

浏览器 `webkitRelativePath` 已是 `文件夹名/定制号/型号/日期/...`。去首段后按既有规则判定：

- 层级 < 4 段 → 归属不到（「目录层级不满足 定制号/型号/定制日期/文件名」）
- 第三段日期非法 → 归属不到（「日期无法识别」）
- 否则展示「定制号｜型号｜日期」

**不做**「条目是否存在」的本地判定（需要查库）；那一项等后端结果填充。本地只标结构性问题。

## 进度

- 分批循环里维护 `batchIndex/batchTotal`（或 `batchBytesDone/batchBytesTotal` 更平滑）
- 批内用 axios `onUploadProgress` 更新当前批百分比
- 总进度 = 已完成批的字节 + 当前批字节 × 批内百分比

## 实测后的范围扩充（2026-10-28 起）

### 路径归一与首段剥离

- 浏览器 `webkitRelativePath` 形态 `文件夹/定制号/型号/日期/文件` 经 multipart 上传后，后端收到的 `originalname` 带首段文件夹名。后端统一剥首段（与前端 `parseFolderEntry` 同口径），`backlog.csv` 判定改为「≤2 段且末段名匹配」。
- busboy 以 latin1 解读中文名会产生 mojibake：`normalizeMultipartFilename` 在展示与归属判定前归一；归属判定只看 ASCII 的号/型号/日期段，不受影响。

### 子目录保留

- 日期目录下的相对子路径（如 `水文版本/说明.txt`）通过 `StagedUpload.relPath` 传入 service，`sanitizeRelPath` 保留目录结构写入 filename；列表展示天然分组，下载时 `Content-Disposition` 取 basename。
- 重名判定按完整相对路径：同目录同名跳过，不同子目录同名共存。

### 白名单解析

```
有效白名单 = resolveDocExtWhitelist(KB_DOC_EXT_WHITELIST) ∪ 包根 filetypes.txt 追加后缀
```

- 内置默认扩至 30 类后缀（办公文档、图片、音视频、固件 bin 等）；系统垃圾文件（`.DS_Store`/`Thumbs.db` 等）静默忽略。
- `KB_DOC_EXT_WHITELIST` 由 compose 显式白名单透传（无 `env_file`，不追加收不到）。
- 包根 `filetypes.txt` 规则：逗号/换行分隔、`#` 注释行忽略、兼容 UTF-8 与 UTF-16 BOM；只认根目录（与 `backlog.csv` 同层）；本身作为配置文件跳过，不进挂载清单、不计文件数。
- fileFilter 放宽到 service 统一判定，避免 multer 因单个未知后缀整批 400；前端清单提前剔除白名单外文件并标红。

### CSV 兼容

- `backlog.csv`：UTF-8 严格优先 → GBK 回退（Node 24 full-ICU 的 `TextDecoder('gbk')` 可用）；双失败才提示另存。
- 定制日期：兼容 `YYYYMMDD` 紧凑格式并归一为 `YYYY-MM-DD`，非法日期仍逐行失败。
