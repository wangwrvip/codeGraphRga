/** 定制台账（平台侧可写）共享契约：status 三值是 api 与 web 的同源事实，不手工镜像。
 *  条目唯一键是三元组 (定制号, 型号集合, 定制日期)——同号允许多行（型号/日期不同即新条目）。 */
export const CUSTOMIZATION_STATUSES = ['in_progress', 'released', 'closed'] as const;
export type CustomizationStatus = (typeof CUSTOMIZATION_STATUSES)[number];

// —— customization-docs：上传限制与类型白名单（api 与 web 同源；design §3/§8）——
export const DOC_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const DOCS_PER_ENTRY = 20;
export const DOC_EXT_WHITELIST = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf', 'txt', 'md', 'csv', 'zip', '7z', 'rar'] as const;

/** 魔数表：白名单后缀 → 头部必须匹配的字节（键为小写后缀）。OOXML 与 zip 共享 zip 容器魔数，
 *  不做内部结构区分（后缀已白名单化，design §3）。文本类见 DOC_TEXT_EXTS（无魔数，以头 4KB 含 0x00 判伪装）。 */
export const DOC_MAGIC_BYTES: Readonly<Record<string, readonly number[]>> = {
  doc: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  xls: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  ppt: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  docx: [0x50, 0x4b, 0x03, 0x04],
  xlsx: [0x50, 0x4b, 0x03, 0x04],
  pptx: [0x50, 0x4b, 0x03, 0x04],
  zip: [0x50, 0x4b, 0x03, 0x04],
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d],
  '7z': [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c],
  rar: [0x52, 0x61, 0x72, 0x21],
};
export const DOC_TEXT_EXTS = ['txt', 'md', 'csv'] as const;

/** 上传件视图（两面同形；sha256 不出 API 面——design §5） */
export interface CustomizationDocView {
  id: number;
  filename: string;
  sizeBytes: number;
  contentType: string | null;
  uploadedByName: string | null;
  createdAt: string;
}
