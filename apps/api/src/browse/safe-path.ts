import { realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

/** 防穿越三重收口（design doc 第 3 节）：词法 resolve+startsWith → 物理 realpath 前缀断言 → 错误映射（上层 403/404）。 */
export class PathEscapeError extends Error {
  constructor(msg: string) { super(msg); this.name = 'PathEscapeError'; }
}

/** 词法收口：resolve 后必须等于 workdir（目录树根用）或以其 + sep 为前缀。同步、无 IO。 */
export function resolveInsideWorkdir(workdir: string, rel: string): string {
  if (rel.includes('\0')) throw new PathEscapeError('路径含 NUL 字节');
  const root = resolve(workdir);
  const abs = resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + sep)) throw new PathEscapeError(`路径越界：${rel.slice(0, 80)}`);
  return abs;
}

/** 物理收口：realpath 解析符号链接后同样必须仍在 workdir 内。目标不存在时 ENOENT 原样抛出（上层映射 404）。 */
export async function assertRealpathInside(abs: string, workdir: string): Promise<void> {
  const [physical, root] = await Promise.all([realpath(abs), realpath(workdir)]);
  if (physical !== root && !physical.startsWith(root + sep)) throw new PathEscapeError('符号链接越界');
}

/** 二进制嗅探：首段出现 NUL 即判二进制（design doc 第 3 节：首 8KB 含 NUL → 415） */
export function sniffBinary(buf: Buffer): boolean {
  return buf.includes(0);
}
