/** 本地最小 multer 模块声明（design §12）：multer 2.0.2 无自带类型、仓库未装 @types/multer
 *  （pnpm store 实证）。只声明本域用到的形状——diskStorage 回调与磁盘暂存后的文件对象。
 *  若未来安装 @types/multer，删除本文件（两处声明并存会冲突）。 */
declare module 'multer' {
  export interface MulterFile {
    fieldname: string;
    originalname: string;
    encoding: string;
    mimetype: string;
    size: number;
    destination: string;
    filename: string;
    path: string;
    buffer?: Buffer;
  }
  export interface DiskStorageOptions {
    destination: string | ((req: unknown, file: MulterFile, cb: (err: Error | null, destination: string) => void) => void);
    filename: (req: unknown, file: MulterFile, cb: (err: Error | null, filename: string) => void) => void;
  }
  export function diskStorage(options: DiskStorageOptions): unknown;
  /** multer(options) 的顶层选项形状（fix-task16 缺陷#1 补）：
   *  defParamCharset 是 busboy 1.6 的参数解码字符集——multer 2.0.2 实证不透传该键
   *  （index.js 只取 storage/dest/limits/preservePath/fileFilter），声明在此表意并作升级
   *  护栏；2.0.2 下的中文文件名修复在 doc-upload-http 的 normalizeMultipartFilename。 */
  export interface Options {
    storage?: unknown;
    dest?: string;
    limits?: { fileSize?: number; files?: number; fields?: number; fieldNameSize?: number; fieldSize?: number; parts?: number; headerPairs?: number };
    preservePath?: boolean;
    fileFilter?: (req: unknown, file: MulterFile, cb: (err: Error | null, accept: boolean) => void) => void;
    defParamCharset?: string;
  }
}
