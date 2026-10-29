import { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DOC_BATCH_MAX_FILES, DOC_MAX_FILE_BYTES } from '@kb/shared';
import type { MulterFile } from 'multer';
import { resolveUploadRoot } from './doc-storage.service';
// ⚠️ 批量栈**不设 fileFilter**（与单文件栈的关键差异）：白名单可由包根 filetypes.txt 声明追加
// （2026-10-29），而它本身是 multipart 的一部分——fileFilter 执行时可能还没到达，无法预知。
// 白名单+魔数+大小全在 service 的 precheck 统一判定（拒绝后 staging 即回收），安全性不降。

/**
 * 文件夹批量导入的 multer 栈（与单文件栈刻意分离）。
 *
 * 与 `docUploadInterceptorOptions` 的三点不同，且每一点都是必需的：
 * 1. `limits.files = DOC_BATCH_MAX_FILES + 1`：不是上限本身，而是**超限探测**——multer 到达上限
 *    会抛 LIMIT_FILE_COUNT，而我们要自己给出「共 N 个，超过 500」的中文提示，故多留 1 个名额让
 *    所有文件先落盘、由 service 统一计数判定。真实上限在 service（`importFolder` 第一道闸）。
 * 2. 每个文件的相对路径由 `preservePath: true` 保进 `originalname`：busboy 默认只取 basename，
 *    而归属判定完全依赖目录结构（定制号/型号/日期）。service 侧拆段后再取 basename 作展示名。
 * 3. `files` 字段名（与前端 FormData 一致），单字段重复 N 份；`files: 1` 的单文件栈不适用于此。
 *
 * 安全：`preservePath` 只是保留字符串，不做任何文件系统操作；路径的绝对路径／`..`／控制字符
 * 判定全部在 service 的 `safeRelativeSegments` 完成，且发生在任何写入之前。
 */
export const docBatchInterceptorOptions = {
  defParamCharset: 'utf-8',
  storage: diskStorage({
    destination: (_req: unknown, _file: MulterFile, cb: (err: Error | null, dir: string) => void) => {
      const dir = join(resolveUploadRoot(), '.staging');
      mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req: unknown, _file: MulterFile, cb: (err: Error | null, name: string) => void) => {
      // 无扩展名、全 uuid：最终键由 service 拼装；批量栈不做单 uuid 回收（多文件时 req 上记单个无意义），
      // 失败回收由 service 对已知路径逐个 discard，剩余的由 24h staging 清扫兜底。
      cb(null, randomUUID());
    },
  }),
  limits: { fileSize: DOC_MAX_FILE_BYTES, files: DOC_BATCH_MAX_FILES + 1 },
  preservePath: true,
};
