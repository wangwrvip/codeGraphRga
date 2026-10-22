import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { queryAsOf } from '@kb/kb-core';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow, workdirOf } from '../common/project-row';
import { assertRealpathInside, PathEscapeError, resolveInsideWorkdir, sniffBinary } from './safe-path';

const FILE_MAX_BYTES = 1_048_576;   // 1MB（design doc 第 3 节）
const SNIFF_BYTES = 8_192;

export interface CommitBrief {
  revision: number;
  author: string;
  date: string;      // ISO
  message: string;   // 服务端截到 200 字符
}

export interface TreeResp {
  dirs: string[];
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;
  asOf: string | null;
}

interface IndexRow {
  path: string;
  revision: number;
  author: string | null;
  commit_date: Date | string;
  message: string | null;
}

@Injectable()
export class BrowseService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** 目录树懒加载：每层只回直接子项，目录在前、各自按名排序；.svn/.codegraph 等隐藏目录不进树。
   *  与 file 一样必须过物理收口：readdir 会跟随最终组件的符号链接，缺了它会列出 workdir 之外的目录。 */
  async tree(projectId: number, rel: string): Promise<TreeResp> {
    const row = await getProjectRow(this.ds, projectId);
    const workdir = workdirOf(row);
    const dir = this.safeAbs(workdir, rel ?? '');
    await this.guard(dir, workdir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      // 指向文件的符号链接：realpath 在 workdir 内故 guard 放行，readdir 此处才报 ENOTDIR
      this.mapFsError(e);
    }
    const dirs: string[] = [];
    const files: Array<{ name: string; size: number }> = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) dirs.push(e.name);
      else if (e.isFile()) files.push({ name: e.name, size: (await stat(join(dir, e.name))).size });
    }
    const cmp = (a: string, b: string) => a.localeCompare(b, 'zh-Hans-CN');
    dirs.sort(cmp);
    files.sort((a, b) => cmp(a.name, b.name));

    // 项目相对路径的唯一事实源 = 实际读取的那个目录（已过 safeAbs 收口）
    // 用 relative 反推，而不是手工归一 rel —— resolve 消解 . 与 ..，手工归一不消解，
    // 两套坐标系会在 "sub/../x" 这类输入上分叉（实际读 /wc/x，索引却查 sub/../x/a.c）。
    const base = relative(workdir, dir).replaceAll('\\', '/');
    const entryPath = (name: string) => (base ? `${base}/${name}` : name);
    const entryPaths = [
      ...dirs.map(entryPath),
      ...files.map((f) => entryPath(f.name)),
    ];

    const [rows, asOf] = await Promise.all([
      entryPaths.length
        ? this.ds.query(
            `SELECT f.path, f.revision, c.author, c.commit_date, LEFT(c.message, 200) AS message
             FROM file_last_commits f
             JOIN commits c ON c.project_id = f.project_id AND c.revision = f.revision
             WHERE f.project_id = $1 AND f.path = ANY($2::text[])`,
            [projectId, entryPaths],
          ) as Promise<IndexRow[]>
        : Promise.resolve([] as IndexRow[]),
      queryAsOf(this.ds, projectId),
    ]);

    const briefs = new Map<string, CommitBrief>();
    for (const row of rows) {
      briefs.set(row.path, {
        revision: row.revision,
        author: row.author ?? '',
        date: new Date(row.commit_date).toISOString(),
        message: row.message ?? '',
      });
    }

    // 目录名来自 readdir，可能是 __proto__（SVN 里合法，非隐藏项）。
    // 用普通对象字面量时 `obj['__proto__'] = brief` 不会建自有属性，而是改写原型：
    // 该目录从 JSON 响应里消失，且未命中的键会继承原型上的 revision/message（truthy），
    // 前端 firstLine() 拿到假 lastCommit 会抛 TypeError 整页崩。
    // Object.create(null) → 原型为 null，__proto__ 变成普通自有键，序列化与取值都正常。
    const dirLastCommits: Record<string, CommitBrief> = Object.create(null);
    for (const dir of dirs) {
      const brief = briefs.get(entryPath(dir));
      if (brief) dirLastCommits[dir] = brief;
    }

    return {
      dirs,
      files: files.map((f) => ({
        ...f,
        lastCommit: briefs.get(entryPath(f.name)) ?? null,
      })),
      dirLastCommits,
      asOf,
    };
  }

  /** 文件内容：1MB 上限 413、NUL 嗅探 415，返回 { content, size, lineCount } */
  async file(projectId: number, rel: string): Promise<{ content: string; size: number; lineCount: number }> {
    if (!rel) throw new HttpException('path 必填', HttpStatus.BAD_REQUEST);
    const row = await getProjectRow(this.ds, projectId);
    const workdir = workdirOf(row);
    const abs = this.safeAbs(workdir, rel);
    await this.guard(abs, workdir);
    const st = await stat(abs);
    if (!st.isFile()) throw new HttpException('文件不存在', HttpStatus.NOT_FOUND);
    if (st.size > FILE_MAX_BYTES) {
      throw new HttpException({ reason: '文件超过 1MB，不支持预览', size: st.size }, HttpStatus.PAYLOAD_TOO_LARGE);
    }
    const fh = await open(abs, 'r');
    let head: Buffer;
    try {
      head = Buffer.alloc(Math.min(SNIFF_BYTES, st.size));
      await fh.read(head, 0, head.length, 0);
    } finally {
      await fh.close();
    }
    if (sniffBinary(head)) {
      throw new HttpException({ reason: '二进制文件不支持预览', size: st.size }, HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    }
    const content = await readFile(abs, 'utf8');
    const lineCount = content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
    return { content, size: st.size, lineCount };
  }

  /** 词法收口 + 统一错误映射：PathEscapeError → 403（词法/物理两处），ENOENT → 404 */
  private safeAbs(workdir: string, rel: string): string {
    try {
      return resolveInsideWorkdir(workdir, rel);
    } catch (e) {
      if (e instanceof PathEscapeError) throw new HttpException('路径越界', HttpStatus.FORBIDDEN);
      throw e;
    }
  }

  /** 物理收口错误映射：realpath 越界 → 403，不存在 → 404 */
  private async guard(abs: string, workdir: string): Promise<void> {
    try {
      await assertRealpathInside(abs, workdir);
    } catch (e) {
      this.mapFsError(e);
    }
  }

  /** fs 错误统一映射（guard 与 readdir 共用）：PathEscapeError → 403；
   *  ENOENT / ENOTDIR → 404（ENOTDIR：路径指向了文件，tree 语义下即"不是目录"）；其余原样上抛。 */
  private mapFsError(e: unknown): never {
    if (e instanceof PathEscapeError) {
      throw new HttpException('路径越界', HttpStatus.FORBIDDEN);
    }
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new HttpException('文件不存在', HttpStatus.NOT_FOUND);
    }
    throw e;
  }
}
