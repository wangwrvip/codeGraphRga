import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PathEscapeError, resolveInsideWorkdir, sniffBinary } from './safe-path';

describe('safe-path：防穿越三重收口之词法层（delta spec：不泄露项目外任何文件）', () => {
  const workdir = join(tmpdir(), 'kb-safe-wd');

  it('例 1：../ 越出 → PathEscapeError', () => {
    expect(() => resolveInsideWorkdir(workdir, '../../etc/passwd')).toThrow(PathEscapeError);
    expect(() => resolveInsideWorkdir(workdir, 'a/../../..')).toThrow(PathEscapeError);
  });

  it('例 2：绝对路径注入 → PathEscapeError', () => {
    expect(() => resolveInsideWorkdir(workdir, '/etc/passwd')).toThrow(PathEscapeError);
  });

  it('例 3：NUL 字节 → PathEscapeError', () => {
    expect(() => resolveInsideWorkdir(workdir, 'a\0b')).toThrow(PathEscapeError);
  });

  it('合法：根（空串/./）与子路径', () => {
    expect(resolveInsideWorkdir(workdir, '')).toBe(workdir);
    expect(resolveInsideWorkdir(workdir, '.')).toBe(workdir);
    expect(resolveInsideWorkdir(workdir, 'libStore/StorePicMgr.c')).toBe(join(workdir, 'libStore/StorePicMgr.c'));
  });
});

describe('safe-path：物理层（realpath 复核 symlink 逃逸）', () => {
  // 每例自建夹具（计划缺陷修正：describe 级单次创建 + afterEach 删除会让后续用例撞已删目录）
  function mkdtempOuter(): string {
    const dir = join(tmpdir(), `kb-safe-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(dir, 'wd', 'sub'), { recursive: true });
    mkdirSync(join(dir, 'outside'), { recursive: true });
    writeFileSync(join(dir, 'outside', 'secret.txt'), 'x');
    symlinkSync(join(dir, 'outside'), join(dir, 'wd', 'link'));   // 工作副本内 symlink 指向外面
    return dir;
  }

  it('例 3（物理）：symlink 指向 workdir 外 → PathEscapeError', async () => {
    const { assertRealpathInside } = await import('./safe-path');
    const base = mkdtempOuter();
    try {
      await expect(assertRealpathInside(join(base, 'wd', 'link'), join(base, 'wd'))).rejects.toThrow(PathEscapeError);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('工作副本内部路径 realpath 通过', async () => {
    const { assertRealpathInside } = await import('./safe-path');
    const base = mkdtempOuter();
    try {
      await expect(assertRealpathInside(join(base, 'wd', 'sub'), join(base, 'wd'))).resolves.toBeUndefined();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('目标不存在 → ENOENT 原样抛出（上层映射 404）', async () => {
    const { assertRealpathInside } = await import('./safe-path');
    const base = mkdtempOuter();
    try {
      await expect(assertRealpathInside(join(base, 'wd', 'nope'), join(base, 'wd'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('sniffBinary：NUL 嗅探', () => {
  it('含 NUL → true；纯文本 → false', () => {
    expect(sniffBinary(Buffer.from([0x23, 0x00, 0x69]))).toBe(true);
    expect(sniffBinary(Buffer.from('int main(void) { return 0; }\n'))).toBe(false);
  });
});
