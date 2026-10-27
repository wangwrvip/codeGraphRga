import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { DOC_MAGIC_BYTES, DOC_TEXT_EXTS } from '@kb/shared';

/** uploads 根解析（design §1.1）：显式注入（测试）> KB_UPLOAD_ROOT（容器 /data/uploads）
 *  > dev 默认 os.tmpdir()/kb-uploads-dev（无配置也可运行——spec 要求）。 */
export function resolveUploadRoot(override?: string): string {
  return override ?? process.env.KB_UPLOAD_ROOT ?? join(tmpdir(), 'kb-uploads-dev');
}

/** 测试注入令牌：new DocStorageService(tmpRoot) 直构亦可（装饰器在 DI 外不起作用） */
export const DOC_STORAGE_ROOT = Symbol('DOC_STORAGE_ROOT');

/** 下载响应头（RFC 5987：中文不乱码；ASCII 段兜底旧客户端——design §4.1） */
export function contentDispositionValue(filename: string): string {
  return `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** 定制上传件存储服务：纯 FS 职责、零 DB 依赖（service 层供库行集合与闸门）。
 *  目录布局：<root>/.staging/<uuid>（暂存，无扩展名）与
 *  <root>/customizations/<project_id>/<customization_id>/<uuid>.<ext>（最终键 = storage_key）。 */
@Injectable()
export class DocStorageService {
  readonly root: string;

  constructor(@Optional() @Inject(DOC_STORAGE_ROOT) rootOverride?: string) {
    this.root = resolve(resolveUploadRoot(rootOverride));
  }

  /** 原始文件名 sanitize（仅存库展示；design §1.2）：\ 转 / 后取 basename 剥路径分量 →
   *  去控制字符 → 去尾部点与空格 → 空 → 400；字节长 >255 截断且保留扩展名。Unicode 原样保留。 */
  sanitizeFilename(raw: unknown): string {
    let name = basename(String(raw ?? '').replaceAll('\\', '/'));
    name = name.replace(/[\x00-\x1f\x7f]/g, '');
    name = name.replace(/[. ]+$/, '');
    if (!name || name === '.' || name === '..' || name === '/') throw new BadRequestException('文件名无效');
    const ext = extname(name);                       // 含点，如 '.docx'
    let stem = name.slice(0, name.length - ext.length);
    const maxStemBytes = 255 - Buffer.byteLength(ext);
    while (stem.length > 0 && Buffer.byteLength(stem) > maxStemBytes) stem = stem.slice(0, -1);
    if (!stem) throw new BadRequestException('文件名无效');
    return stem + ext;
  }

  /** 小写后缀（无扩展名回 ''）；白名单判定在调用方（fileFilter 与 service 各查一遍） */
  extOf(name: string): string {
    const i = name.lastIndexOf('.');
    return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
  }

  /** 单遍流式读 staging 文件：sha256 全量 + 头部窗口魔数校验（design §2 ②/§3）。
   *  魔数不符抛 400；不负责 unlink——调用方 catch-all 统一回收。 */
  async verifyStaging(stagingAbs: string, ext: string): Promise<{ sha256: string; bytes: number }> {
    const HEAD_WINDOW = 4096;   // 文本类伪装判定观察窗（design §3：头 4KB 含 0x00 → 二进制伪装）
    const hash = createHash('sha256');
    let bytes = 0;
    let head = Buffer.alloc(0);
    await new Promise<void>((resolveP, reject) => {
      const rs = createReadStream(stagingAbs);
      // 未设 encoding，chunk 运行时恒为 Buffer；string 分支只为过 @types/node 的联合类型
      rs.on('data', (chunk: string | Buffer) => {
        const data = chunk instanceof Buffer ? chunk : Buffer.from(chunk);
        if (head.length < HEAD_WINDOW) head = Buffer.concat([head, data.subarray(0, HEAD_WINDOW - head.length)]);
        hash.update(data);
        bytes += data.length;
      });
      rs.on('error', reject);
      rs.on('end', resolveP);
    });
    const magic = DOC_MAGIC_BYTES[ext];
    if (magic) {
      const ok = head.length >= magic.length && magic.every((b, i) => head[i] === b);
      if (!ok) throw new BadRequestException('文件内容与扩展名不符');
    } else if ((DOC_TEXT_EXTS as readonly string[]).includes(ext)) {
      if (head.includes(0)) throw new BadRequestException('文件内容与扩展名不符');
    }
    return { sha256: hash.digest('hex'), bytes };
  }

  /** 最终键拼装（路径段全部服务端生成；design §1.1） */
  finalKey(projectId: number, cid: number, ext: string): string {
    return `customizations/${projectId}/${cid}/${randomUUID()}.${ext}`;
  }

  /** 提交：插库成功后 staging → 最终键（同文件系统 rename 原子；design §2 ④） */
  async commit(stagingAbs: string, storageKey: string): Promise<void> {
    const final = this.absOf(storageKey);
    await mkdir(dirname(final), { recursive: true });
    await rename(stagingAbs, final);
  }

  /** 回收（best-effort：调用方 .catch 吞错） */
  async discard(abs: string): Promise<void> {
    await unlink(abs);
  }

  /** 相对键 → 绝对路径；防御 storage_key 越界（库行被篡改时不给任意读开路） */
  absOf(storageKey: string): string {
    const abs = resolve(this.root, storageKey);
    if (abs !== this.root && !abs.startsWith(this.root + sep)) {
      throw new Error(`storage_key 越界：${storageKey}`);
    }
    return abs;
  }

  /** 下载打开：stat 缺失（行在盘丢）→ 410 显式暴露，不回空文件（design §4.1 镜像规则） */
  async openDownload(storageKey: string): Promise<{ stream: Readable; size: number }> {
    const abs = this.absOf(storageKey);
    const st = await stat(abs).catch(() => null);
    if (!st || !st.isFile()) {
      throw new HttpException('文件已不在服务器上（可能已被清理），请联系管理员核对', HttpStatus.GONE);
    }
    return { stream: createReadStream(abs), size: st.size };
  }
}
