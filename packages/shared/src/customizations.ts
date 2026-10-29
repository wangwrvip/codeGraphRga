/** 定制台账（平台侧可写）共享契约：status 三值是 api 与 web 的同源事实，不手工镜像。
 *  条目唯一键是三元组 (定制号, 型号集合, 定制日期)——同号允许多行（型号/日期不同即新条目）。 */
export const CUSTOMIZATION_STATUSES = ['in_progress', 'released', 'closed'] as const;
export type CustomizationStatus = (typeof CUSTOMIZATION_STATUSES)[number];

// —— customization-docs：上传限制与类型白名单（api 与 web 同源；design §3/§8）——
export const DOC_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const DOCS_PER_ENTRY = 20;
/** 文件夹批量导入：单次提交文件总数上限（含根目录 backlog.csv）；超出整批拒绝，不做「处理前 N 个」 */
export const DOC_BATCH_MAX_FILES = 500;
/** 文件夹批量导入：根目录建档文件名（与现有 CSV 导入同 12 列格式） */
export const DOC_BATCH_CSV_NAME = 'backlog.csv';
export const DOC_EXT_WHITELIST = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf', 'txt', 'md', 'csv', 'zip', '7z', 'rar', 'jpg', 'jpeg', 'png', 'bmp', 'gif', 'mp3', 'wav', 'm4a', 'flac', 'ogg', 'mp4', 'avi', 'mkv', 'mov', 'm4v', 'ts', 'bin'] as const;

/** 魔数表：白名单后缀 → 头部必须匹配的**候选魔数列表**（任一命中即过；键为小写后缀）。
 *  OOXML 与 zip 共享 zip 容器魔数，不做内部结构区分（后缀已白名单化，design §3）。
 *  Office 旧格式（doc/xls/ppt）同时收 OLE2 与 zip 容器两种候选——2026-10-29 实测：真实存量
 *  大量「.xls」实为 xlsx 改后缀（WPS/手工改名，Excel 与 WPS 均能正常打开），只认 OLE2 会误杀。
 *  文本类见 DOC_TEXT_EXTS（无魔数，以头 4KB 含 0x00 判伪装）。 */
export const DOC_MAGIC_BYTES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  doc: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], [0x50, 0x4b, 0x03, 0x04]],
  xls: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], [0x50, 0x4b, 0x03, 0x04]],
  ppt: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], [0x50, 0x4b, 0x03, 0x04]],
  docx: [[0x50, 0x4b, 0x03, 0x04]],
  xlsx: [[0x50, 0x4b, 0x03, 0x04]],
  pptx: [[0x50, 0x4b, 0x03, 0x04]],
  zip: [[0x50, 0x4b, 0x03, 0x04]],
  pdf: [[0x25, 0x50, 0x44, 0x46, 0x2d]],
  '7z': [[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]],
  rar: [[0x52, 0x61, 0x72, 0x21]],
  // 图片（2026-10-28 扩：定制文档常含现场照片与截图）
  jpg: [[0xff, 0xd8, 0xff]],
  jpeg: [[0xff, 0xd8, 0xff]],
  png: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  bmp: [[0x42, 0x4d]],
  gif: [[0x47, 0x49, 0x46, 0x38]],   // GIF87a/GIF89a 共享前缀 GIF8
  // 音视频（2026-10-28 扩）。mp3/mp4/mov/ts/m4v/bin 无可靠固定魔数（mp4 的 ftyp 在偏移 4 且 size 可变、
  // mp3 无 ID3 时是 MPEG 帧头多种形态）——不配魔数即自动落「只算 sha256 不校验内容」分支，大小闸仍生效。
  wav: [[0x52, 0x49, 0x46, 0x46]],   // RIFF（avi 同头，两者都过）
  avi: [[0x52, 0x49, 0x46, 0x46]],
  mkv: [[0x1a, 0x45, 0xdf, 0xa3]],   // EBML
  flac: [[0x66, 0x4c, 0x61, 0x43]],  // fLaC
  ogg: [[0x4f, 0x67, 0x67, 0x53]],   // OggS
};
export const DOC_TEXT_EXTS = ['txt', 'md', 'csv'] as const;

/** 运行时后缀白名单（2026-10-29 可配置化）：环境变量 KB_DOC_EXT_WHITELIST 逗号分隔（如
 *  `docx,xlsx,pdf,jpg`），未设置/全无效时回退内置 DOC_EXT_WHITELIST。api 侧 fileFilter 与
 *  precheck 每请求解析（照 resolveUploadRoot 惰性先例），web 经 GET /customizations/doc-accept 拉取。 */
export function resolveDocExtWhitelist(env?: string): readonly string[] {
  if (!env || !env.trim()) return DOC_EXT_WHITELIST;
  const exts = env.split(/[,，]/).map((e) => e.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
  return exts.length > 0 ? [...new Set(exts)] : DOC_EXT_WHITELIST;
}

/** 上次件视图（两面同形；sha256 不出 API 面——design §5） */
export interface CustomizationDocView {
  id: number;
  filename: string;
  sizeBytes: number;
  contentType: string | null;
  uploadedByName: string | null;
  createdAt: string;
}

/** 文件夹批量导入结果（api 与 web 同源）。
 *  create 复用 CSV 导入的逐行报告形态；files 为逐文件结果，path 是用户在所选文件夹内的相对路径。 */
export interface BatchImportFileOutcome {
  /** 文件夹内相对路径（原样回显，用于人工核对归属与定位问题文件） */
  path: string;
  filename: string;
  /** 定位到的条目标识「号｜型号｜日期」；条目未找到时为 null */
  entry: string | null;
  reason?: string;
}

export interface BatchImportOutcome {
  create:
    | { total: number; inserted: string[]; skipped: Array<{ entry: string; reason: string }>; failed: Array<{ line: number; customId: string | null; reason: string }>; warnings: Array<{ entry: string; reason: string }> }
    | null;
  files: {
    total: number;
    succeeded: BatchImportFileOutcome[];
    skipped: BatchImportFileOutcome[];
    failed: BatchImportFileOutcome[];
  };
}
