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
}
