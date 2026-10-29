import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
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

/** 清扫回报（不写审计——平台运维动作，回报即结果，design §7） */
export interface SweepReport {
  running: boolean;        // true = 已有清扫在进行，本次未执行（互斥闸）
  scannedFiles: number;
  deletedFiles: number;
  deletedBytes: number;
  prunedDirs: number;
  stoppedEarly: boolean;   // 保险丝：单次删除满 1000 停（防 DB 抖动读空集合误判全删）
  stagingCleaned: number;  // .staging 中 mtime > 24h 的残留清理数
}

const SWEEP_FUSE = 1000;
const SWEEP_STAGING_TTL_MS = 24 * 3600_000;

/** 定制上传件存储服务：纯 FS 职责、零 DB 依赖（service 层供库行集合与闸门）。
 *  目录布局：<root>/.staging/<uuid>（暂存，无扩展名）与
 *  <root>/customizations/<project_id>/<customization_id>/<uuid>.<ext>（最终键 = storage_key）。 */
@Injectable()
export class DocStorageService {
  private readonly logger = new Logger(DocStorageService.name);
  readonly root: string;
  private sweeping = false;

  constructor(@Optional() @Inject(DOC_STORAGE_ROOT) rootOverride?: string) {
    this.root = resolve(resolveUploadRoot(rootOverride));
  }

  /** 原始文件名 sanitize（仅存库展示；design §1.2）：\ 转 / 后取 basename 剥路径分量 →
   *  去控制字符 → 去尾部点与空格 → 空 → 400；字节长 >255 截断且保留扩展名。Unicode 原样保留。 */
  sanitizeFilename(raw: unknown): string {
    let name = basename(String(raw ?? '').replaceAll('\\', '/'));
    return this.sanitizeNameCore(name);
  }

  /**
   * 子路径版 sanitize（批量导入专用，2026-10-29）：保留「日期目录下的相对子路径」——
   * `水文版本/说明.txt` 原样入库展示，目录结构成为文件名的一部分（列表可见、天然分组）。
   * 每一段独立做与 sanitizeFilename 相同的清洗；段数 ≤8、总长 ≤400（filename 列 255 上限内留余量，
   * 相对路径含分隔符后仍受 VARCHAR(255) 约束——超长整体拒绝而非截断，保目录信息完整）。
   */
  sanitizeRelPath(raw: unknown): string {
    const unified = String(raw ?? '').replaceAll('\\', '/');
    const segs = unified.split('/').filter((s) => s !== '');
    if (segs.length === 0 || segs.length > 8) throw new BadRequestException('文件名无效');
    const cleaned = segs.map((s) => this.sanitizeNameCore(s));
    const out = cleaned.join('/');
    if (Buffer.byteLength(out) > 255) throw new BadRequestException('文件路径过长（≤255 字节）');
    return out;
  }

  /** 纯文件名清洗本体（剥路径分量 → 控制字符 → 尾部点空 → 空值拒绝 → stem 截断保扩展名） */
  private sanitizeNameCore(name: string): string {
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
      // 候选列表任一命中即过（doc/xls/ppt 的 OLE2 与 zip 双容器等场景；随机字节仍全不中）
      const ok = magic.some((m) => head.length >= m.length && m.every((b, i) => head[i] === b));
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

  /** 孤儿清扫（design §7 五道闸）：仅扫 customizations/ 子树（.staging 与根外不在范围——在传文件
   *  天然不可见）；lstat 非 regular file 一律跳过（符号链接不跟随、不删）；先收集后删除；自底向上
   *  修剪空目录（customizations/ 本身保留）；保险丝 1000；进程内互斥。行无盘不动库（镜像规则）。
   *  verifyKeys（终审 N1，闭 TOCTOU 竞态）：对**待删受害者集合**删前批量重查，命中（=库行已提交）
   *  的从受害者剔除——不变量「rename 严格后于事务提交」⇒ 盘上文件存在即库行已提交，快照 SELECT 与
   *  walk 之间并发提交的活文件由此保住；被剔除的计入 scannedFiles 但不计 deletedFiles。重查本身抛错
   *  则整轮中止（fail-safe：无法核实就不删）。
   *  逐条容错（终审 N3）：lstat/unlink/rmdir 单点失败（ENOENT/EPERM/ENOTEMPTY 等并发碰撞）仅记
   *  warn 跳过该条，不中断整轮。 */
  async sweep(knownKeys: Iterable<string>, verifyKeys?: (keys: string[]) => Promise<Set<string>>): Promise<SweepReport> {
    if (this.sweeping) {
      return { running: true, scannedFiles: 0, deletedFiles: 0, deletedBytes: 0, prunedDirs: 0, stoppedEarly: false, stagingCleaned: 0 };
    }
    this.sweeping = true;
    try {
      // 让出微任务窗口：清扫体其余为同步 FS，无此让位则并发触发永不重叠、互斥闸不可观测
      //（首轮进行中时二轮直接 running:true 短路——admin 手动触发撞上启动扫即此路径）
      await Promise.resolve();
      const keys = new Set(knownKeys);
      const custRoot = join(this.root, 'customizations');
      const orphans: Array<{ rel: string; abs: string; size: number }> = [];
      let scanned = 0;
      const walk = (dir: string): void => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          const abs = join(dir, ent.name);
          let st: Stats;
          try {
            st = lstatSync(abs);   // lstat：符号链接自身，不跟随
          } catch (e) {
            this.logger.warn(`sweep lstat 跳过 ${abs}：${(e as Error).message}`);   // readdir→lstat 间隙被并发删
            continue;
          }
          if (st.isDirectory()) walk(abs);
          else if (st.isFile()) {
            scanned += 1;
            // rel 按 root 锚定 = storage_key 形态（finalKey 产物 / DB storage_key，含 customizations/ 前缀）
            const rel = relative(this.root, abs).split(sep).join('/');
            if (!keys.has(rel)) orphans.push({ rel, abs, size: st.size });
          }
          // 其余（符号链接/FIFO 等）跳过：不删
        }
      };
      if (existsSync(custRoot)) walk(custRoot);
      const stoppedEarly = orphans.length > SWEEP_FUSE;
      let victims = stoppedEarly ? orphans.slice(0, SWEEP_FUSE) : orphans;
      if (verifyKeys && victims.length > 0) {
        const alive = await verifyKeys(victims.map((v) => v.rel));
        if (alive.size > 0) victims = victims.filter((v) => !alive.has(v.rel));
      }
      let deletedFiles = 0;
      let deletedBytes = 0;
      for (const v of victims) {
        try {
          unlinkSync(v.abs);
        } catch (e) {
          this.logger.warn(`sweep unlink 跳过 ${v.rel}：${(e as Error).message}`);   // 并发 docDelete 撞 ENOENT 等
          continue;
        }
        deletedFiles += 1;
        deletedBytes += v.size;
      }
      let prunedDirs = 0;
      const prune = (dir: string): void => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          if (ent.isDirectory()) prune(join(dir, ent.name));
        }
        if (dir !== custRoot && readdirSync(dir).length === 0) {
          try {
            rmdirSync(dir);
            prunedDirs += 1;
          } catch (e) {
            // ENOTEMPTY 等（并发 commit 撞 mkdir→rename 间隙，目录又非空）跳过本目录，下轮再扫
            this.logger.warn(`sweep rmdir 跳过 ${dir}：${(e as Error).message}`);
          }
        }
      };
      if (existsSync(custRoot)) prune(custRoot);
      let stagingCleaned = 0;
      const staging = join(this.root, '.staging');
      if (existsSync(staging)) {
        const cutoff = Date.now() - SWEEP_STAGING_TTL_MS;
        for (const ent of readdirSync(staging, { withFileTypes: true })) {
          if (!ent.isFile()) continue;
          const abs = join(staging, ent.name);
          try {
            if (lstatSync(abs).mtimeMs >= cutoff) continue;
            unlinkSync(abs);
          } catch (e) {
            this.logger.warn(`sweep staging 清理跳过 ${abs}：${(e as Error).message}`);
            continue;
          }
          stagingCleaned += 1;
        }
      }
      return { running: false, scannedFiles: scanned, deletedFiles, deletedBytes, prunedDirs, stoppedEarly, stagingCleaned };
    } finally {
      this.sweeping = false;
    }
  }
}
