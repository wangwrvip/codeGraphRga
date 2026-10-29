import { BadRequestException, ConflictException, Inject, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import type { Readable } from 'node:stream';
import type { DataSource, EntityManager } from 'typeorm';
import { writeAudit } from '@kb/kb-core';
import type { CustomizationStatus } from '@kb/shared';
import { DOC_BATCH_CSV_NAME, DOC_BATCH_MAX_FILES, DOC_MAX_FILE_BYTES, DOCS_PER_ENTRY, resolveDocExtWhitelist, type BatchImportOutcome, type CustomizationDocView } from '@kb/shared';
import { DocStorageService, type SweepReport } from './doc-storage.service';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SessionUser } from '../auth/sessions.guard';

/** multipart 已落 staging 的上传体（HTTP 层由 multer file 构造；design §2 ②）。
 *  relPath（批量导入专用，2026-10-29）：日期目录下的相对子路径（`水文版本/说明.txt`）——
 *  存在时 precheck 用 sanitizeRelPath 保留目录结构进 filename（列表展示天然分组），下载名仍取 basename。 */
export interface StagedUpload { path: string; originalname: string; mimetype: string; size: number; relPath?: string; extraExts?: string[] }

/** 文件夹批量导入的一项：文件夹内相对路径 + 已落 staging 的上传体；根 backlog.csv 额外携带解析后的行 */
export interface BatchFolderItem { path: string; staged: StagedUpload; csvRows?: unknown[] }

/** 下载产物：controller 设置头后包 StreamableFile（design §4.1） */
export interface DocDownload { filename: string; contentType: string | null; sizeBytes: number; stream: Readable }

export interface CustomizationRevisionView {
  id: number;
  revision: number;
  /** null = 该修订尚未同步进 commits（读取时 LEFT JOIN 不上）；前端渲染灰标不可点 */
  commit: { author: string; date: string; message: string } | null;
}

export interface CustomizationView {
  id: number;
  customId: string;
  models: string[];
  customDate: string;
  summary: string | null;
  category: string | null;
  customer: string | null;
  status: CustomizationStatus;
  releaseConfirmBy: string | null;
  releasePublishBy: string | null;
  releaseFirmware: string | null;
  releaseDate: string | null;
  /** 平台上传件数（doc_links 形态已于 2026-10-28 移除，上传件是唯一文档形态） */
  docFiles: number;
  createdAt: string;
  updatedAt: string;
  revisions: CustomizationRevisionView[];
}

export interface ImportOutcome {
  total: number;
  /** 新建条目的展示键「号｜型号/型号｜日期」 */
  inserted: string[];
  skipped: Array<{ entry: string; reason: 'exists' | 'duplicate-in-file' }>;
  failed: Array<{ line: number; customId: string | null; reason: string }>;
  /** 条目已建但修订关联被跳过等（不阻塞、不回滚条目） */
  warnings: Array<{ entry: string; reason: string }>;
}

/** 三元组三项的统一上限（DTO 形状闸同源） */
const MAX_MODELS = 20;
const MAX_REVISIONS_PER_ENTRY = 100;

/** 状态词映射：CSV 中文词与 enum 值都收；只在 service 一处，避免 web/api 两套字典漂移 */
const STATUS_WORDS: Record<string, CustomizationStatus> = {
  进行中: 'in_progress',
  已发布: 'released',
  已关闭: 'closed',
  in_progress: 'in_progress',
  released: 'released',
  closed: 'closed',
};

interface EntryPayload {
  customId: string;
  models: string[];
  customDate: string;
  summary: string | null;
  category: string | null;
  customer: string | null;
  status: CustomizationStatus;
  releaseConfirmBy: string | null;
  releasePublishBy: string | null;
  releaseFirmware: string | null;
  releaseDate: string | null;
}

export interface EntryDbRow {
  id: number;
  custom_id: string;
  models: string[];
  custom_date: string;
  summary: string | null;
  category: string | null;
  customer: string | null;
  status: CustomizationStatus;
  release_confirm_by: string | null;
  release_publish_by: string | null;
  release_firmware: string | null;
  release_date: string | null;
  docs_count?: number;
  created_at: Date;
  updated_at: Date;
}

/** 修订行（LEFT JOIN commits 的装配形状；customization-entry 的 mine 复用） */
export interface RevDbRow {
  id: number; customization_id: number; revision: number;
  commit_author: string | null; commit_date: Date | null; commit_message: string | null;
}

const SELECT_ENTRY = `SELECT c.id, c.custom_id, c.models, to_char(c.custom_date,'YYYY-MM-DD') AS custom_date,
  c.summary, c.category, c.customer, c.status,
  c.release_confirm_by, c.release_publish_by, c.release_firmware,
  to_char(c.release_date,'YYYY-MM-DD') AS release_date,
  c.created_at, c.updated_at, coalesce(dc.n, 0) AS docs_count
  FROM customizations c
  LEFT JOIN (SELECT customization_id, count(*)::int AS n FROM customization_docs GROUP BY 1) dc ON dc.customization_id = c.id`;

const SELECT_REVS = `SELECT r.id, r.customization_id, r.revision, cm.author AS commit_author,
  cm.commit_date AS commit_date, cm.message AS commit_message
  FROM customization_revisions r
  LEFT JOIN commits cm ON cm.project_id = r.project_id AND cm.revision = r.revision`;

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === '23505';
}

/** DELETE/UPDATE 的 query 返回解包（缺陷#2，fix-task16）：TypeORM 0.3.31 postgres driver 对
 *  raw.command 为 DELETE/UPDATE 的语句把结果包成 [rows, rowCount] 元组（PostgresQueryRunner.js
 *  198-206），INSERT/SELECT 直返行数组。消费 DELETE…RETURNING 的行前统一经此归一——把元组直接当
 *  行数组用时 rows[0] 是内层行数组（恒 truthy），零行命中不再报 404、行字段全 undefined。 */
function returningRows<T>(res: unknown): T[] {
  return (Array.isArray(res) && Array.isArray((res as unknown[])[0]) ? (res as unknown[])[0] : res) as T[];
}

function actorBrief(actor: SessionUser): { id: number; username: string; role: string } {
  return { id: actor.id, username: actor.username, role: actor.role };
}

/** 三元组展示键：同号可多行，单靠号无法消歧 */
function entryLabel(customId: string, models: string[], customDate: string): string {
  return `${customId}｜${models.join('/')}｜${customDate}`;
}

function tripleKey(customId: string, models: string[], customDate: string): string {
  return JSON.stringify([customId, models, customDate]);
}

/**
 * 文件夹批量导入的路径归一：把浏览器提交的相对路径（`A/B/c.docx`，Windows 下可能带 `\`）
 * 拆成安全路径段。以下情形一律拒绝（抛 400）——路径来自客户端，不可信：
 * - 绝对路径（`/x`、`C:\x`、`\\server\x`）
 * - 含 `..` 段或空段（`a//b`）
 * - 含控制字符或段名超长
 * 返回值用于归属判定与报告回显，绝不参与存储路径拼装。
 */
function safeRelativeSegments(rawPath: string): string[] {
  const unified = String(rawPath ?? '').replace(/\\/g, '/');
  const invalid = (why: string) => new BadRequestException(`导入路径不合法（${why}）：${rawPath}`);
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) throw invalid('不允许绝对路径');
  const segs = unified.split('/');
  if (segs.some((s) => s === '..')) throw invalid('不允许包含 .. 路径段');
  if (segs.some((s) => s === '')) throw invalid('不允许空路径段');
  if (segs.some((s) => /[\x00-\x1f\x7f]/.test(s))) throw invalid('不允许控制字符');
  if (segs.some((s) => Buffer.byteLength(s) > 255)) throw invalid('路径段过长');
  return segs;
}

/** 批量导入的目录日期段归一：接受 `YYYYMMDD` 与 `YYYY-MM-DD`，返回 `YYYY-MM-DD`；不合法返回 null */
function normalizeBatchDate(seg: string): string | null {
  const s = seg.trim();
  let y: string, m: string, d: string;
  if (/^\d{8}$/.test(s)) { y = s.slice(0, 4); m = s.slice(4, 6); d = s.slice(6, 8); }
  else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { [y, m, d] = s.split('-'); }
  else return null;
  const mi = Number(m), di = Number(d);
  if (mi < 1 || mi > 12 || di < 1 || di > 31) return null;
  const dt = new Date(Date.UTC(Number(y), mi - 1, di));
  // 反查回填：拒绝 20260231 这类「格式对但日期不存在」的值
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== mi - 1 || dt.getUTCDate() !== di) return null;
  return `${y}-${m}-${d}`;
}

/**
 * 定制台账读写面（平台侧可写；扫描管线方案的平台渲染半边由此取代）。
 *
 * 语义要点（design 定稿，实现不得走样）：
 * - 条目唯一键是三元组 (project_id, custom_id, models, custom_date)：同号允许多行；
 *   models 一律归一（trim/去空/去重/排序）后落库与比较（PG 数组相等按元素与顺序）。
 * - 导入「只新增跳过」是**整行跳过**：已存在条目连关联版本列也不追认，绝不 UPDATE。
 * - 修订合法性只在写入时校验（不 FK commits）：单条添加未同步 → 400 拒绝（防死链与错号）；
 *   导入时未同步 → 条目照建、该关联跳过进 warnings（建档主体价值优先）。
 * - 已停用项目：所有写方法前置 409（同 sync.controller 的 assertEnabled 句式）；读不闸。
 * - 原生 SQL UPDATE 不触发 @UpdateDateColumn：所有 UPDATE 显式 updated_at = now()。
 * - DATE 列出口一律 to_char（node-pg 把 DATE 解析成本地零点 Date，直接回传有时区漂移）。
 */
@Injectable()
export class CustomizationsService {
  private readonly logger = new Logger(CustomizationsService.name);

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly storage: DocStorageService,
  ) {}

  async list(projectId: number): Promise<CustomizationView[]> {
    await this.requireProject(projectId);
    const entries = (await this.ds.query(`${SELECT_ENTRY} WHERE c.project_id=$1 ORDER BY c.id`, [projectId])) as EntryDbRow[];
    const revs = (await this.ds.query(`${SELECT_REVS} WHERE r.project_id=$1 ORDER BY r.revision`, [projectId])) as Array<{
      id: number; customization_id: number; revision: number;
      commit_author: string | null; commit_date: Date | null; commit_message: string | null;
    }>;
    return this.groupViews(entries, revs);
  }

  async create(projectId: number, body: unknown, actor: SessionUser): Promise<CustomizationView> {
    return this.doCreate(projectId, body, actor, { createdBy: null });
  }

  /** customization-entry：全局面创建——写 created_by，审计 detail 标 via:'entry'（design §4） */
  async createAs(projectId: number, body: unknown, actor: SessionUser): Promise<CustomizationView> {
    return this.doCreate(projectId, body, actor, { createdBy: actor.id, via: 'entry' });
  }

  private async doCreate(
    projectId: number,
    body: unknown,
    actor: SessionUser,
    opts: { createdBy: number | null; via?: 'entry' },
  ): Promise<CustomizationView> {
    await this.assertWritable(projectId);
    const p = this.parsePayload(body);
    await this.assertTripleFree(projectId, p, null);
    try {
      await this.ds.transaction(async (mgr) => {
        await this.insertEntry(mgr, projectId, p, opts.createdBy);
        await writeAudit(mgr, projectId, 'customization', 'ok', {
          action: 'create',
          ...(opts.via ? { via: opts.via } : {}),
          actor: actorBrief(actor),
          customId: p.customId,
          models: p.models,
          customDate: p.customDate,
        });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('相同定制号、型号、日期的条目已存在');
      throw e;
    }
    const [view] = await this.loadViews(projectId, p);
    return view;
  }

  async update(projectId: number, cid: number, body: unknown, actor: SessionUser, via?: 'entry'): Promise<CustomizationView> {
    await this.assertWritable(projectId);
    const current = await this.requireEntry(projectId, cid);
    const p = this.parsePayload(body);
    const tripleChanged =
      current.custom_id !== p.customId ||
      current.custom_date !== p.customDate ||
      JSON.stringify(current.models) !== JSON.stringify(p.models);
    if (tripleChanged) await this.assertTripleFree(projectId, p, cid);

    const changed = this.diffEntry(current, p);
    try {
      await this.ds.transaction(async (mgr) => {
        await mgr.query(
          `UPDATE customizations SET custom_id=$1, models=$2, custom_date=$3, summary=$4, category=$5,
           customer=$6, status=$7, release_confirm_by=$8, release_publish_by=$9, release_firmware=$10,
           release_date=$11, updated_at=now() WHERE id=$12 AND project_id=$13`,
          [
            p.customId, p.models, p.customDate, p.summary, p.category, p.customer, p.status,
            p.releaseConfirmBy, p.releasePublishBy, p.releaseFirmware,
            p.releaseDate ? p.releaseDate : null,
            cid, projectId,
          ],
        );
        await writeAudit(mgr, projectId, 'customization', 'ok', {
          action: 'update',
          ...(via ? { via } : {}),
          actor: actorBrief(actor),
          customId: p.customId,
          changed,
        });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('相同定制号、型号、日期的条目已存在');
      throw e;
    }
    const [view] = await this.loadViews(projectId, p);
    return view;
  }

  async remove(projectId: number, cid: number, actor: SessionUser): Promise<void> {
    await this.assertWritable(projectId);
    const entry = await this.requireEntry(projectId, cid);
    const revRows = (await this.ds.query(
      `SELECT count(*)::int AS n FROM customization_revisions WHERE customization_id=$1`,
      [cid],
    )) as Array<{ n: number }>;
    await this.ds.transaction(async (mgr) => {
      await mgr.query(`DELETE FROM customizations WHERE id=$1 AND project_id=$2`, [cid, projectId]);
      await writeAudit(mgr, projectId, 'customization', 'ok', {
        action: 'delete',
        actor: actorBrief(actor),
        customId: entry.custom_id,
        models: entry.models,
        customDate: entry.custom_date,
        revisions: revRows[0]?.n ?? 0,
      });
    });
  }

  async addRevision(projectId: number, cid: number, revision: number, actor: SessionUser): Promise<CustomizationView> {
    await this.assertWritable(projectId);
    const entry = await this.requireEntry(projectId, cid);
    const hit = (await this.ds.query(`SELECT 1 FROM commits WHERE project_id=$1 AND revision=$2`, [
      projectId,
      revision,
    ])) as unknown[];
    if (!hit[0]) {
      throw new BadRequestException(
        `修订 r${revision} 尚未同步进知识库，无法关联；请确认修订号或稍等同步完成`,
      );
    }
    const cnt = (await this.ds.query(
      `SELECT count(*)::int AS n FROM customization_revisions WHERE customization_id=$1`,
      [cid],
    )) as Array<{ n: number }>;
    if ((cnt[0]?.n ?? 0) >= MAX_REVISIONS_PER_ENTRY) {
      throw new BadRequestException(`每个定制条目最多关联 ${MAX_REVISIONS_PER_ENTRY} 个修订`);
    }
    try {
      await this.ds.transaction(async (mgr) => {
        await mgr.query(
          `INSERT INTO customization_revisions (customization_id, project_id, revision) VALUES ($1,$2,$3)`,
          [cid, projectId, revision],
        );
        await writeAudit(mgr, projectId, 'customization', 'ok', {
          action: 'revision-add',
          actor: actorBrief(actor),
          customId: entry.custom_id,
          revision,
        });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`修订 r${revision} 已关联到本条目`);
      throw e;
    }
    const [view] = await this.loadViewById(projectId, cid);
    return view;
  }

  async removeRevision(projectId: number, cid: number, revision: number, actor: SessionUser): Promise<CustomizationView> {
    await this.assertWritable(projectId);
    const entry = await this.requireEntry(projectId, cid);
    await this.ds.transaction(async (mgr) => {
      const rows = returningRows<{ id: number }>(await mgr.query(
        `DELETE FROM customization_revisions WHERE customization_id=$1 AND revision=$2 RETURNING id`,
        [cid, revision],
      ));
      if (!rows[0]) throw new NotFoundException('修订关联不存在');
      await writeAudit(mgr, projectId, 'customization', 'ok', {
        action: 'revision-remove',
        actor: actorBrief(actor),
        customId: entry.custom_id,
        revision,
      });
    });
    const [view] = await this.loadViewById(projectId, cid);
    return view;
  }

  /**
   * CSV 行导入（只新增跳过）：逐行独立事务（行失败只回滚该行，不阻塞其余行）；
   * 校验与归一全在本方法（web 只做解码/切分/表头映射，字段原样字符串传递）。
   */
  async importRows(projectId: number, rows: unknown[], actor: SessionUser): Promise<ImportOutcome> {
    await this.assertWritable(projectId);
    const result: ImportOutcome = { total: rows.length, inserted: [], skipped: [], failed: [], warnings: [] };
    const seenInFile = new Set<string>();
    const existing = await this.loadTripleKeys(projectId);

    for (let idx = 0; idx < rows.length; idx++) {
      const raw = rows[idx];
      const line = typeof (raw as { line?: unknown })?.line === 'number' ? (raw as { line: number }).line : idx + 1;
      try {
        const p = this.parseImportRow(raw, `第 ${line} 行`);
        const label = entryLabel(p.customId, p.models, p.customDate);
        const key = tripleKey(p.customId, p.models, p.customDate);
        if (seenInFile.has(key)) {
          result.skipped.push({ entry: label, reason: 'duplicate-in-file' });
          continue;
        }
        seenInFile.add(key);
        if (existing.has(key)) {
          result.skipped.push({ entry: label, reason: 'exists' });
          continue;
        }

        // 修订同步校验：未同步的不是行失败——条目照建、该关联跳过进 warnings
        let synced: number[] = [];
        if (p.revisions.length > 0) {
          const found = (await this.ds.query(
            `SELECT revision FROM commits WHERE project_id=$1 AND revision = ANY($2)`,
            [projectId, p.revisions],
          )) as Array<{ revision: number }>;
          synced = found.map((r) => r.revision);
        }

        await this.ds.transaction(async (mgr) => {
          const rows2 = (await this.insertEntry(mgr, projectId, p)) as Array<{ id: number }>;
          for (const rv of synced) {
            await mgr.query(
              `INSERT INTO customization_revisions (customization_id, project_id, revision) VALUES ($1,$2,$3)`,
              [rows2[0].id, projectId, rv],
            );
          }
        });
        existing.add(key);
        result.inserted.push(label);
        for (const rv of p.revisions) {
          if (!synced.includes(rv)) {
            result.warnings.push({ entry: label, reason: `修订 r${rv} 尚未同步进知识库，未挂关联` });
          }
        }
      } catch (e) {
        if (e instanceof BadRequestException) {
          result.failed.push({ line, customId: safeCustomId(raw), reason: e.message });
          continue;
        }
        if (isUniqueViolation(e)) {
          // 并发导入同三元组：unique 兜底，按已存在跳过报告
          result.skipped.push({ entry: safeEntryLabel(raw), reason: 'exists' });
          continue;
        }
        throw e;
      }
    }

    await writeAudit(this.ds, projectId, 'customization', 'ok', {
      action: 'import',
      actor: actorBrief(actor),
      total: result.total,
      insertedCount: result.inserted.length,
      skippedCount: result.skipped.length,
      failedCount: result.failed.length,
      // 有界性：failed 明细截前 50 条（计数仍准确），防 detail 无界膨胀
      failed: result.failed.slice(0, 50).map((f) => ({ line: f.line, reason: f.reason })),
    });
    return result;
  }

  // ---------- customization-docs：上传（design §2：魔数→事务{闸门/count/insert/审计}→rename）----------

  /** 台账面上传：闸门 = 归属（404 同形）+ 停用（409）+ FOR UPDATE 串行化 + count ≤20。
   *  失败回收统一在 catch-all（含 precheck 拒绝分支——终审 N2 收口）——staging 零残留是硬约束（spec ①）。 */
  async docUploadLedger(projectId: number, cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView> {
    try {
      // precheck 移入 try（终审 N2）：拒绝（白名单外/空文件/超限）同样走 catch-all discard 即时回收
      const pre = this.precheckUpload(staged);
      const verified = await this.storage.verifyStaging(staged.path, pre.ext);
      const { key, row } = await this.ds.transaction(async (mgr) => {
        // $1=cid(params[0])、$2=projectId(params[1])——FOR UPDATE OF c 把并发上传压成串行（count 上限防绕，design §2.1）
        const gate = (await mgr.query(
          `SELECT c.id, p.disabled_at FROM customizations c JOIN projects p ON p.id = c.project_id
           WHERE c.id = $1 AND c.project_id = $2 FOR UPDATE OF c`,
          [cid, projectId],
        )) as Array<{ id: number; disabled_at: Date | null }>;
        if (!gate[0]) throw new NotFoundException('定制条目不存在');
        if (gate[0].disabled_at) throw new ConflictException('项目已停用，无法维护定制台账；请先恢复');
        return this.insertDocRow(mgr, cid, projectId, { ...pre, contentType: pre.contentType, bytes: verified.bytes, sha256: verified.sha256 }, null, actor);
      });
      await this.storage.commit(staged.path, key).catch(() => {
        // rename 失败（磁盘满/权限）：行留库（下载 410 显式暴露，镜像规则不动库）+ 回收 staging + 500（design §2.1）
        throw new InternalServerErrorException('文件保存失败，请稍后重试或联系管理员');
      });
      return { id: row.id, filename: pre.filename, sizeBytes: verified.bytes, contentType: pre.contentType,
        uploadedByName: actor.username, createdAt: new Date(row.created_at).toISOString() };
    } catch (e) {
      await this.storage.discard(staged.path).catch(() => {});   // 任一失败分支：回收 staging（零残留）
      throw e;
    }
  }

  /** 录入员面上传：created_by=当前用户 否则 404 同形（防枚举）；审计带 via:'entry'（照 createAs 先例） */
  async docUploadEntry(cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView> {
    try {
      const pre = this.precheckUpload(staged);   // 同台账面：移入 try，拒绝分支即时回收（终审 N2）
      const verified = await this.storage.verifyStaging(staged.path, pre.ext);
      const { key, row } = await this.ds.transaction(async (mgr) => {
        // $1=cid(params[0])、$2=actor.id(params[1])——归属边界 + 行锁 + 停用 409 一查询收口
        const gate = (await mgr.query(
          `SELECT c.id, c.project_id, p.disabled_at FROM customizations c JOIN projects p ON p.id = c.project_id
           WHERE c.id = $1 AND c.created_by = $2 FOR UPDATE OF c`,
          [cid, actor.id],
        )) as Array<{ id: number; project_id: number; disabled_at: Date | null }>;
        if (!gate[0]) throw new NotFoundException('定制条目不存在');
        if (gate[0].disabled_at) throw new ConflictException('项目已停用，无法维护定制台账；请先恢复');
        return this.insertDocRow(mgr, cid, gate[0].project_id, { ...pre, contentType: pre.contentType, bytes: verified.bytes, sha256: verified.sha256 }, 'entry', actor);
      });
      await this.storage.commit(staged.path, key).catch(() => {
        throw new InternalServerErrorException('文件保存失败，请稍后重试或联系管理员');
      });
      return { id: row.id, filename: pre.filename, sizeBytes: verified.bytes, contentType: pre.contentType,
        uploadedByName: actor.username, createdAt: new Date(row.created_at).toISOString() };
    } catch (e) {
      await this.storage.discard(staged.path).catch(() => {});
      throw e;
    }
  }

  /** 上传前置归一：文件名 sanitize + 后缀白名单 + 空文件/大小复核（fileFilter 已拦过一遍，service 独立可测故再查）
   *  + mimetype 截断（终审 N4：content_type 列 VARCHAR(128)，multipart 头客户端可控且不限长，直插超长撞 22001 → 500）。 */
  private precheckUpload(staged: StagedUpload): { filename: string; ext: string; contentType: string | null } {
    const filename = staged.relPath !== undefined
      ? this.storage.sanitizeRelPath(staged.relPath)      // 批量导入：保留子目录相对路径
      : this.storage.sanitizeFilename(staged.originalname);
    const ext = this.storage.extOf(filename);
    // 白名单 = 环境变量解析结果 ∪ 批量导入时包根 filetypes.txt 声明的追加后缀（extraExts）
    const whitelist = [...resolveDocExtWhitelist(process.env.KB_DOC_EXT_WHITELIST), ...(staged.extraExts ?? [])];
    if (!ext || !whitelist.includes(ext)) {
      throw new BadRequestException('不支持的文件类型，仅允许办公文档、图片、音视频与常用归档格式（可在包根 filetypes.txt 声明追加后缀）');
    }
    if (staged.size === 0) throw new BadRequestException('不能上传空文件');
    if (staged.size > DOC_MAX_FILE_BYTES) throw new BadRequestException('单个文件不能超过 50MB');
    // 截到 ≤128 字节且不切半个多字节字符（照 sanitizeFilename 截断先例；PG varchar 按字符计，按字节截更保守）
    let contentType: string | null = staged.mimetype || null;
    while (contentType && Buffer.byteLength(contentType) > 128) contentType = contentType.slice(0, -1);
    return { filename, ext, contentType };
  }

  /** 事务内插库：count 判定 + INSERT（storage_key 服务端拼装）+ 审计。两入口复用。 */
  private async insertDocRow(
    mgr: EntityManager,
    cid: number,
    projectId: number,
    doc: { filename: string; ext: string; contentType: string | null; bytes: number; sha256: string },
    via: 'entry' | null,
    actor: SessionUser,
  ): Promise<{ key: string; row: { id: number; created_at: Date } }> {
    // count：$1=cid(params[0])——事务内判定，配合 FOR UPDATE 才闭得住并发
    const cnt = (await mgr.query('SELECT count(*)::int AS n FROM customization_docs WHERE customization_id = $1', [cid])) as Array<{ n: number }>;
    if ((cnt[0]?.n ?? 0) >= DOCS_PER_ENTRY) throw new BadRequestException('每条定制最多上传 20 个文档');
    const key = this.storage.finalKey(projectId, cid, doc.ext);
    // INSERT 参数序：$1=customization_id(0)、$2=filename(1)、$3=storage_key(2)、$4=size_bytes(3)、$5=content_type(4)、$6=sha256(5)、$7=uploaded_by(6)
    const rows = (await mgr.query(
      `INSERT INTO customization_docs (customization_id, filename, storage_key, size_bytes, content_type, sha256, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [cid, doc.filename, key, doc.bytes, doc.contentType, doc.sha256, actor.id],
    )) as Array<{ id: number; created_at: Date }>;
    await writeAudit(mgr, projectId, 'customization', 'ok', {
      action: 'doc-upload',
      ...(via ? { via } : {}),
      filename: doc.filename,
      bytes: doc.bytes,
      sha256: doc.sha256.slice(0, 8),
      actor: { id: actor.id, username: actor.username, role: actor.role },
    });
    return { key, row: rows[0] };
  }

  // ---------- customization-docs：文件夹批量导入（brief：选文件夹 → 先建档 → 再挂文件）----------

  /**
   * 文件夹批量导入。入参 files 为「文件夹内相对路径 + 已落 staging 的上传体」。
   * 顺序（不可调换）：① 总量闸 → ② 路径安全闸 → ③ backlog.csv 建档（复用 importRows）→ ④ 按三级目录挂文件。
   * 失败语义（用户确认）：建档逐行独立、文件逐文件独立，失败只进报告；唯二整批拒绝是总量超限与路径穿越。
   * 每次 docUploadLedger 内部已含配额/类型/魔数/重名之外的既有全部闸门。
   */
  async importFolder(
    projectId: number,
    items: Array<{ path: string; staged: StagedUpload; csvRows?: unknown[] }>,
    actor: SessionUser,
  ): Promise<BatchImportOutcome> {
    await this.assertWritable(projectId);

    // ① 总量闸：含 CSV 在内的文件总数；超出整批拒绝，不做「处理前 N 个」（brief 决定）
    if (items.length > DOC_BATCH_MAX_FILES) {
      throw new BadRequestException(`单次最多导入 ${DOC_BATCH_MAX_FILES} 个文件，请分批提交`);
    }

    // ② 路径安全闸：相对路径视为不可信——绝对路径 / 含 .. 段 / 归一后越界，一律整批拒绝（写入前判定）
    // 真实 HTTP 形态的相对路径总是「所选文件夹名/…」（浏览器 webkitRelativePath 且批量栈 preservePath:true，
    // curl 模拟同形）——**首段是文件夹名，不是定制号**。2026-10-28 实际验证发现原实现直接把 segs[0] 当
    // 定制号、CSV 判定要求恰 1 段，真实浏览器路径全军覆没（「未找到根目录 backlog.csv」）。
    // 剥离规则（与前端 batch-import.ts 的 parseEntry 完全同口径）：
    //   挂文件 → **一律剥首段**（「文件夹/号/型号/日期/文件…」≥5 段；裸 4 段无前缀形态无法与
    //            「缺日期的带前缀路径」区分，按不满足层级拒绝——提示用户检查目录）；
    //   CSV   → 最后一段是 backlog.csv 且总段数 ≤2（「文件夹/backlog.csv」与裸「backlog.csv」都认，无歧义）。
    const normalized = items.map((it) => {
      const segs = safeRelativeSegments(it.path);
      return { ...it, segs, body: segs.slice(1) };
    });
    const csvItem = normalized.find(
      (it) => it.segs.length <= 2 && it.segs[it.segs.length - 1].toLowerCase() === DOC_BATCH_CSV_NAME,
    );
    if (!csvItem) throw new BadRequestException(`未找到根目录 ${DOC_BATCH_CSV_NAME}`);

    // ③ 建档：复用 CSV 导入（逐行独立事务、三元组已存在跳过、脏行只入 failed）
    const create = csvItem.csvRows && csvItem.csvRows.length > 0
      ? await this.importRows(projectId, csvItem.csvRows, actor)
      : { total: 0, inserted: [], skipped: [], failed: [], warnings: [] };

    // ④ 挂文件：按 定制号/型号/日期/… 定位条目，逐文件走既有单文件上传管道
    const tripleIndex = await this.loadTripleIndex(projectId);
    const files: BatchImportOutcome['files'] = { total: 0, succeeded: [], skipped: [], failed: [] };

    for (const it of normalized) {
      if (it === csvItem) continue;                       // CSV 本体不是文档
      // 包根配置文件（filetypes.txt 追加白名单声明）同样不是文档——不挂载不计入文件数
      if (it.segs.length <= 2 && it.segs[it.segs.length - 1].toLowerCase() === 'filetypes.txt') continue;
      files.total += 1;
      // 报告回显的 filename 取纯文件名（preservePath 下 originalname 是全路径；入库展示名由 precheck 的 sanitize 再剥一次）
      const base = { path: it.path, filename: it.body[it.body.length - 1] ?? it.staged.originalname, entry: null as string | null };
      // 剥前缀后三级目录不足 → 无法判定归属（真实浏览器路径恒为「文件夹名/号/型号/日期/文件」5 段起）
      if (it.body.length < 4) {
        files.failed.push({ ...base, reason: '目录层级不满足 定制号/型号/定制日期/文件名' });
        await this.storage.discard(it.staged.path).catch(() => {});
        continue;
      }
      const [customId, model, dateSeg] = it.body;
      const date = normalizeBatchDate(dateSeg);
      const label = date ? entryLabel(customId, [model], date) : null;
      const cid = date ? tripleIndex.get(tripleKey(customId, [model], date)) : undefined;
      if (cid === undefined) {
        files.failed.push({ ...base, entry: label, reason: '定制条目不存在（请先在 backlog.csv 中建档）' });
        await this.storage.discard(it.staged.path).catch(() => {});
        continue;
      }
      const withEntry = { ...base, entry: label };
      const relStaged: StagedUpload = { ...it.staged, relPath: it.body.slice(3).join('/') };
      // 重名跳过须在上传**之前**判定（按归一后的完整相对路径比对：同目录同名跳过、不同子目录同名共存）
      if (await this.docNameExists(cid, relStaged)) {
        files.skipped.push({ ...withEntry, reason: '同名文件已存在' });
        await this.storage.discard(it.staged.path).catch(() => {});
        continue;
      }
      try {
        await this.docUploadLedger(projectId, cid, relStaged, actor);
        files.succeeded.push(withEntry);
      } catch (e) {
        // 单文件失败不阻塞其余（brief 决定）：docUploadLedger 内部已回收 staging
        const reason = e instanceof BadRequestException || e instanceof ConflictException || e instanceof NotFoundException
          ? (e as Error).message
          : '文件保存失败，请稍后重试或联系管理员';
        files.failed.push({ ...withEntry, reason });
      }
    }

    await writeAudit(this.ds, projectId, 'customization', 'ok', {
      action: 'import-folder',
      actor: actorBrief(actor),
      total: items.length,
      createdCount: create.inserted.length,
      fileOkCount: files.succeeded.length,
      fileSkippedCount: files.skipped.length,
      fileFailedCount: files.failed.length,
      // 有界性：失败明细截前 50 条（计数仍准确），防 detail 无界膨胀
      filesFailed: files.failed.slice(0, 50).map((f) => ({ path: f.path, reason: f.reason })),
    });

    return { create, files };
  }

  /** 三元组 → cid 索引（日期归一 YYYY-MM-DD，与 tripleKey 同源） */
  private async loadTripleIndex(projectId: number): Promise<Map<string, number>> {
    const rows = (await this.ds.query(
      `SELECT id, custom_id, models, to_char(custom_date,'YYYY-MM-DD') AS custom_date FROM customizations WHERE project_id=$1`,
      [projectId],
    )) as Array<{ id: number; custom_id: string; models: string[] | null; custom_date: string }>;
    return new Map(rows.map((r) => [tripleKey(r.custom_id, r.models ?? [], r.custom_date), r.id]));
  }

  /** 同条目下是否已有同名展示文件（重名跳过判定；取 sanitize 后的 filename 全值比对，含子目录路径） */
  private async docNameExists(cid: number, staged: StagedUpload): Promise<boolean> {
    let filename: string;
    try {
      filename = staged.relPath !== undefined ? this.storage.sanitizeRelPath(staged.relPath) : this.storage.sanitizeFilename(staged.originalname);
    } catch { return false; }
    const rows = (await this.ds.query(
      'SELECT 1 FROM customization_docs WHERE customization_id = $1 AND filename = $2 LIMIT 1',
      [cid, filename],
    )) as unknown[];
    return rows.length > 0;
  }

  // ---------- customization-docs：读面与删除（design §4/§5）----------

  /** 上传件明细列表：按需拉取（台账详情卡选中时 / 录入页展开时）；读面不闸停用 */
  async docListLedger(projectId: number, cid: number): Promise<CustomizationDocView[]> {
    await this.requireEntry(projectId, cid);
    return this.listDocRows(cid);
  }

  async docListEntry(cid: number, actor: SessionUser): Promise<CustomizationDocView[]> {
    const own = (await this.ds.query('SELECT id FROM customizations WHERE id = $1 AND created_by = $2', [
      cid, actor.id,   // $1=cid(params[0])、$2=actor.id(params[1])
    ])) as unknown[];
    if (!own[0]) throw new NotFoundException('定制条目不存在');
    return this.listDocRows(cid);
  }

  private async listDocRows(cid: number): Promise<CustomizationDocView[]> {
    // $1=cid(params[0])；size_bytes 是 BIGINT——pg 原生查询回字符串，读侧 Number() 归一
    const rows = (await this.ds.query(
      `SELECT d.id, d.filename, d.size_bytes, d.content_type, u.username AS uploaded_by_name, d.created_at
       FROM customization_docs d LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.customization_id = $1 ORDER BY d.id`,
      [cid],
    )) as Array<{ id: number; filename: string; size_bytes: string | number; content_type: string | null; uploaded_by_name: string | null; created_at: Date }>;
    return rows.map((r) => ({ id: r.id, filename: r.filename, sizeBytes: Number(r.size_bytes),
      contentType: r.content_type, uploadedByName: r.uploaded_by_name, createdAt: new Date(r.created_at).toISOString() }));
  }

  async docDownloadLedger(projectId: number, cid: number, docId: number): Promise<DocDownload> {
    await this.requireEntry(projectId, cid);
    return this.docDownload(cid, docId);
  }

  async docDownloadEntry(cid: number, actor: SessionUser, docId: number): Promise<DocDownload> {
    const own = (await this.ds.query('SELECT id FROM customizations WHERE id = $1 AND created_by = $2', [
      cid, actor.id,   // $1=cid(params[0])、$2=actor.id(params[1])
    ])) as unknown[];
    if (!own[0]) throw new NotFoundException('定制条目不存在');
    return this.docDownload(cid, docId);
  }

  /** 单行取回 + 开流；size 用 stat 实测值（Content-Length 以盘为准） */
  private async docDownload(cid: number, docId: number): Promise<DocDownload> {
    // $1=docId(params[0])、$2=cid(params[1])
    const rows = (await this.ds.query(
      'SELECT filename, content_type, storage_key FROM customization_docs WHERE id = $1 AND customization_id = $2',
      [docId, cid],
    )) as Array<{ filename: string; content_type: string | null; storage_key: string }>;
    if (!rows[0]) throw new NotFoundException('文档不存在');
    const file = await this.storage.openDownload(rows[0].storage_key);
    return { filename: rows[0].filename, contentType: rows[0].content_type, sizeBytes: file.size, stream: file.stream };
  }

  /** 单删：事务删行+审计 → 提交后 best-effort unlink（失败仅 log，清扫兜底——spec ④）；写面停用 409 */
  async docDeleteLedger(projectId: number, cid: number, docId: number, actor: SessionUser): Promise<void> {
    await this.assertWritable(projectId);
    await this.requireEntry(projectId, cid);
    await this.docDelete(cid, docId, projectId, null, actor);
  }

  async docDeleteEntry(cid: number, actor: SessionUser, docId: number): Promise<void> {
    // $1=cid(params[0])、$2=actor.id(params[1])——归属边界 + 停用 409 + project_id 一查询收口
    //（删除无需行锁：DELETE 自身原子；fake 路由注意此查询与上传 FOR UPDATE 版仅差尾部锁子句）
    const gate = (await this.ds.query(
      `SELECT c.id, c.project_id, p.disabled_at FROM customizations c JOIN projects p ON p.id = c.project_id
       WHERE c.id = $1 AND c.created_by = $2`,
      [cid, actor.id],
    )) as Array<{ id: number; project_id: number; disabled_at: Date | null }>;
    if (!gate[0]) throw new NotFoundException('定制条目不存在');
    if (gate[0].disabled_at) throw new ConflictException('项目已停用，无法维护定制台账；请先恢复');
    await this.docDelete(cid, docId, gate[0].project_id, 'entry', actor);
  }

  private async docDelete(cid: number, docId: number, projectId: number, via: 'entry' | null, actor: SessionUser): Promise<void> {
    const key = await this.ds.transaction(async (mgr) => {
      // DELETE 参数序：$1=docId(params[0])、$2=cid(params[1])；返回经 returningRows 解包（缺陷#2）
      const rows = returningRows<{ filename: string; size_bytes: string | number; storage_key: string }>(await mgr.query(
        'DELETE FROM customization_docs WHERE id = $1 AND customization_id = $2 RETURNING filename, size_bytes, storage_key',
        [docId, cid],
      ));
      if (!rows[0]) throw new NotFoundException('文档不存在');
      await writeAudit(mgr, projectId, 'customization', 'ok', {
        action: 'doc-delete',
        ...(via ? { via } : {}),
        filename: rows[0].filename,
        bytes: Number(rows[0].size_bytes),
        actor: { id: actor.id, username: actor.username, role: actor.role },
      });
      return rows[0].storage_key;
    });
    // best-effort unlink（失败仅 log，清扫兜底——spec ④）。try/catch 而非 .catch：absOf 的同步抛
    // 发生在 .catch 所附着的 discard() promise 求值之前，attach 的兜底接不住（缺陷#2 live 500 成因）
    try {
      await this.storage.discard(this.storage.absOf(key));
    } catch (e) {
      this.logger.warn(`docDelete 物理文件删除失败（清扫兜底）key=${key}：${(e as Error).message}`);
    }
  }

  // ---------- customization-docs：孤儿清扫（design §7）----------

  /** 孤儿清扫编排：全量 storage_key → DocStorage.sweep。启动惰性扫（CustomizationsModule
   *  onApplicationBootstrap）与 admin 手动端点共用；不写审计（design §7——盘无行才删，行无盘
   *  绝不动库，下载 410 已显式暴露）。删前重查回调（终审 N1，闭 TOCTOU）：快照 SELECT 与 walk
   *  之间并发提交的活文件由 sweep 内对受害者集合的批量重查剔除——不变量「rename 严格后于事务
   *  提交」保证重查命中即可安全保留；重查抛错则整轮中止（fail-safe：无法核实就不删）。 */
  async sweepOrphanDocs(): Promise<SweepReport> {
    const rows = (await this.ds.query('SELECT storage_key FROM customization_docs')) as Array<{ storage_key: string }>;
    return this.storage.sweep(rows.map((r) => r.storage_key), async (victimKeys) => {
      // $1=受害者键数组(params[0])——只查待删集合（WHERE = ANY），不重拉全量
      const live = (await this.ds.query(
        'SELECT storage_key FROM customization_docs WHERE storage_key = ANY($1)',
        [victimKeys],
      )) as Array<{ storage_key: string }>;
      return new Set(live.map((r) => r.storage_key));
    });
  }

  // ---------- 内部：查询与装配 ----------

  private groupViews(entries: EntryDbRow[], revs: RevDbRow[]): CustomizationView[] {
    return groupCustomizationViews(entries, revs);
  }

  private async loadViews(projectId: number, p: EntryPayload): Promise<CustomizationView[]> {
    const entries = (await this.ds.query(
      `${SELECT_ENTRY} WHERE c.project_id=$1 AND c.custom_id=$2 AND c.models=$3 AND c.custom_date=$4`,
      [projectId, p.customId, p.models, p.customDate],
    )) as EntryDbRow[];
    if (!entries[0]) throw new NotFoundException('定制条目不存在');
    const revs = (await this.ds.query(`${SELECT_REVS} WHERE r.project_id=$1 AND r.customization_id=$2 ORDER BY r.revision`, [
      projectId,
      entries[0].id,
    ])) as Array<{
      id: number; customization_id: number; revision: number;
      commit_author: string | null; commit_date: Date | null; commit_message: string | null;
    }>;
    return this.groupViews(entries, revs);
  }

  private async loadViewById(projectId: number, cid: number): Promise<CustomizationView[]> {
    const entries = (await this.ds.query(`${SELECT_ENTRY} WHERE c.project_id=$1 AND c.id=$2`, [
      projectId,
      cid,
    ])) as EntryDbRow[];
    if (!entries[0]) throw new NotFoundException('定制条目不存在');
    const revs = (await this.ds.query(`${SELECT_REVS} WHERE r.project_id=$1 AND r.customization_id=$2 ORDER BY r.revision`, [
      projectId,
      cid,
    ])) as Array<{
      id: number; customization_id: number; revision: number;
      commit_author: string | null; commit_date: Date | null; commit_message: string | null;
    }>;
    return this.groupViews(entries, revs);
  }

  private async loadTripleKeys(projectId: number): Promise<Set<string>> {
    const rows = (await this.ds.query(
      `SELECT custom_id, models, to_char(custom_date,'YYYY-MM-DD') AS custom_date FROM customizations WHERE project_id=$1`,
      [projectId],
    )) as EntryDbRow[];
    return new Set(rows.map((r) => tripleKey(r.custom_id, r.models ?? [], r.custom_date)));
  }

  private async insertEntry(
    mgr: { query: DataSource['query'] },
    projectId: number,
    p: EntryPayload,
    createdBy: number | null = null,
  ): Promise<unknown> {
    return mgr.query(
      `INSERT INTO customizations (project_id, custom_id, models, custom_date, summary, category, customer,
       status, release_confirm_by, release_publish_by, release_firmware, release_date, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [
        projectId, p.customId, p.models, p.customDate, p.summary, p.category, p.customer, p.status,
        p.releaseConfirmBy, p.releasePublishBy, p.releaseFirmware, p.releaseDate, createdBy,
      ],
    );
  }

  private async requireProject(projectId: number): Promise<void> {
    const rows = (await this.ds.query(`SELECT id FROM projects WHERE id=$1`, [projectId])) as Array<{ id: number }>;
    if (!rows[0]) throw new NotFoundException('项目不存在');
  }

  /** 写路径专用：项目不存在 404；已停用 409（同 sync.controller assertEnabled 句式） */
  private async assertWritable(projectId: number): Promise<void> {
    const rows = (await this.ds.query(`SELECT id, disabled_at FROM projects WHERE id=$1`, [
      projectId,
    ])) as Array<{ id: number; disabled_at: Date | null }>;
    if (!rows[0]) throw new NotFoundException('项目不存在');
    if (rows[0].disabled_at) {
      throw new ConflictException('项目已停用，无法维护定制台账；请先恢复');
    }
  }

  private async requireEntry(projectId: number, cid: number): Promise<EntryDbRow> {
    const rows = (await this.ds.query(`${SELECT_ENTRY} WHERE c.project_id=$1 AND c.id=$2`, [
      projectId,
      cid,
    ])) as EntryDbRow[];
    if (!rows[0]) throw new NotFoundException('定制条目不存在');
    return rows[0];
  }

  private async assertTripleFree(projectId: number, p: EntryPayload, excludeId: number | null): Promise<void> {
    const sql = `SELECT 1 FROM customizations WHERE project_id=$1 AND custom_id=$2 AND models=$3 AND custom_date=$4${
      excludeId !== null ? ' AND id<>$5' : ''
    }`;
    const params = excludeId !== null ? [projectId, p.customId, p.models, p.customDate, excludeId] : [projectId, p.customId, p.models, p.customDate];
    const rows = (await this.ds.query(sql, params)) as unknown[];
    if (rows[0]) throw new ConflictException('相同定制号、型号、日期的条目已存在');
  }

  // ---------- 内部：解析与归一 ----------

  private parsePayload(body: unknown): EntryPayload {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('定制条目必须是对象');
    const r = body as Record<string, unknown>;
    const at = '定制条目';
    return {
      customId: normalizeCustomId(r.customId, at),
      models: normalizeModels(r.models, at),
      customDate: normalizeDate(r.customDate, at, '定制日期'),
      summary: normalizeText(r.summary, at, '摘要', 2000),
      category: normalizeText(r.category, at, '类别', 64),
      customer: normalizeText(r.customer, at, '客户名', 128),
      status: normalizeStatus(r.status, at),
      releaseConfirmBy: normalizeText(r.releaseConfirmBy, at, '研发确认人', 64),
      releasePublishBy: normalizeText(r.releasePublishBy, at, '测试发布人', 64),
      releaseFirmware: normalizeText(r.releaseFirmware, at, '固件版本', 128),
      releaseDate: r.releaseDate === undefined || r.releaseDate === null || r.releaseDate === ''
        ? null
        : normalizeDate(r.releaseDate, at, '发布日期'),
    };
  }

  /** 导入行解析：web 传来的字段是原样字符串（空串=未填），归一与校验只在此处 */
  private parseImportRow(raw: unknown, at: string): EntryPayload & { revisions: number[] } {
    if (typeof raw !== 'object' || raw === null) throw new BadRequestException(`${at}：必须是对象`);
    const r = raw as Record<string, unknown>;
    const revisionsRaw = r.revisions === undefined || r.revisions === null ? [] : r.revisions;
    if (!Array.isArray(revisionsRaw)) throw new BadRequestException(`${at}：关联版本必须是数组`);
    const revisions: number[] = [];
    for (const tok of revisionsRaw) {
      if (typeof tok !== 'string') throw new BadRequestException(`${at}：关联版本每项必须是字符串`);
      const n = parseRevisionToken(tok);
      if (n === null) throw new BadRequestException(`${at}：关联版本含非法修订号「${tok}」（应为正整数，可带 r 前缀）`);
      revisions.push(n);
    }
    const uniqRevs = [...new Set(revisions)];
    if (uniqRevs.length > MAX_REVISIONS_PER_ENTRY) {
      throw new BadRequestException(`${at}：关联版本最多 ${MAX_REVISIONS_PER_ENTRY} 个`);
    }
    return {
      customId: normalizeCustomId(r.customId, at),
      models: normalizeModels(r.models, at),
      customDate: normalizeDate(r.customDate, at, '定制日期'),
      summary: normalizeText(r.summary, at, '摘要', 2000),
      category: normalizeText(r.category, at, '类别', 64),
      customer: normalizeText(r.customer, at, '客户名', 128),
      status: normalizeStatus(r.status, at),
      releaseConfirmBy: normalizeText(r.releaseConfirmBy, at, '研发确认人', 64),
      releasePublishBy: normalizeText(r.releasePublishBy, at, '测试发布人', 64),
      releaseFirmware: normalizeText(r.releaseFirmware, at, '固件版本', 128),
      releaseDate: r.releaseDate === undefined || r.releaseDate === null || r.releaseDate === ''
        ? null
        : normalizeDate(r.releaseDate, at, '发布日期'),
      revisions: uniqRevs,
    };
  }

  /** 审计用行级 diff：仅变化字段进 changed（from/to 均字符串化） */
  private diffEntry(current: EntryDbRow, p: EntryPayload): Array<{ field: string; from: string; to: string }> {
    const pairs: Array<[string, string, string]> = [
      ['customId', current.custom_id, p.customId],
      ['models', (current.models ?? []).join(' / '), p.models.join(' / ')],
      ['customDate', current.custom_date, p.customDate],
      ['summary', current.summary ?? '', p.summary ?? ''],
      ['category', current.category ?? '', p.category ?? ''],
      ['customer', current.customer ?? '', p.customer ?? ''],
      ['status', current.status, p.status],
      ['releaseConfirmBy', current.release_confirm_by ?? '', p.releaseConfirmBy ?? ''],
      ['releasePublishBy', current.release_publish_by ?? '', p.releasePublishBy ?? ''],
      ['releaseFirmware', current.release_firmware ?? '', p.releaseFirmware ?? ''],
      ['releaseDate', current.release_date ?? '', p.releaseDate ?? ''],
    ];
    return pairs.filter(([, from, to]) => from !== to).map(([field, from, to]) => ({ field, from, to }));
  }
}

// ---------- 模块级纯函数：归一（service 私有用，导出仅为单测方便时再提） ----------

function normalizeCustomId(raw: unknown, at: string): string {
  if (typeof raw !== 'string') throw new BadRequestException(`${at}：定制号必须是字符串`);
  const v = raw.trim();
  if (!v) throw new BadRequestException(`${at}：定制号不能为空`);
  if (v.length > 64) throw new BadRequestException(`${at}：定制号长度不能超过 64 字符`);
  return v;
}

export function normalizeModels(raw: unknown, at: string, maxItems: number = MAX_MODELS): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new BadRequestException(`${at}：型号不能为空（至少 1 项）`);
  if (raw.length > maxItems) throw new BadRequestException(`${at}：型号最多 ${maxItems} 项`);
  const cleaned: string[] = [];
  for (const m of raw) {
    if (typeof m !== 'string') throw new BadRequestException(`${at}：型号每项必须是字符串`);
    const v = m.trim();
    if (!v) continue;
    if (v.length > 64) throw new BadRequestException(`${at}：型号每项长度不能超过 64 字符`);
    cleaned.push(v);
  }
  const uniq = [...new Set(cleaned)].sort();
  if (uniq.length === 0) throw new BadRequestException(`${at}：型号不能为空（至少 1 项）`);
  return uniq;
}

/** 日期归一：YYYY-MM-DD、YYYY/M/D（Excel 直接输日期的常见产物）与 YYYYMMDD（8 位紧凑，
 *  2026-10-28 扩：文件夹批量导入的目录名即此格式，用户顺手抄进 CSV 属常态）都收，其余拒绝 */
function normalizeDate(raw: unknown, at: string, label: string): string {
  if (typeof raw !== 'string') throw new BadRequestException(`${at}：${label}必须是字符串`);
  const s = raw.trim();
  let y: number, mo: number, d: number;
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  const m8 = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) { y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]); }
  else if (m8) { y = Number(m8[1]); mo = Number(m8[2]); d = Number(m8[3]); }
  else throw new BadRequestException(`${at}：${label}格式应为 YYYY-MM-DD`);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new BadRequestException(`${at}：${label}不是有效日期`);
  }
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeStatus(raw: unknown, at: string): CustomizationStatus {
  if (raw === undefined || raw === null || raw === '') return 'in_progress';
  if (typeof raw !== 'string') throw new BadRequestException(`${at}：状态必须是字符串`);
  // hasOwn 守卫：'__proto__'/'toString' 等键会命中原型链上的 truthy 值，被当状态返回后
  // 撞 DB CHECK 变 500（导入路径还会打破行级事务与审计红线）——必须挡在归一层
  const key = raw.trim();
  const hit = Object.hasOwn(STATUS_WORDS, key) ? STATUS_WORDS[key] : undefined;
  if (!hit) throw new BadRequestException(`${at}：状态只能是 进行中 / 已发布 / 已关闭`);
  return hit;
}

function normalizeText(raw: unknown, at: string, label: string, max: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new BadRequestException(`${at}：${label}必须是字符串`);
  const v = raw.trim();
  if (!v) return null;
  if (v.length > max) throw new BadRequestException(`${at}：${label}长度不能超过 ${max} 字符`);
  return v;
}

/** 修订号解析：剥 r/R 前缀后的严格正整数；非法返回 null */
function parseRevisionToken(tok: string): number | null {
  const v = tok.trim().replace(/^[rR]/, '');
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n > 0 ? n : null;
}

function safeCustomId(raw: unknown): string | null {
  const v = (raw as { customId?: unknown } | null)?.customId;
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : null;
}

function safeEntryLabel(raw: unknown): string {
  const r = raw as { customId?: unknown; models?: unknown; customDate?: unknown } | null;
  const customId = typeof r?.customId === 'string' ? r.customId.trim() : '?';
  const models = Array.isArray(r?.models)
    ? (r!.models as unknown[]).filter((m): m is string => typeof m === 'string' && m.trim() !== '').map((m) => m.trim()).join('/')
    : '?';
  const customDate = typeof r?.customDate === 'string' ? r.customDate.trim() : '?';
  return `${customId}｜${models}｜${customDate}`;
}

/** 视图装配（模块级导出：customization-entry 的 mine 复用同一分组逻辑，design 决策 4） */
export function groupCustomizationViews(entries: EntryDbRow[], revs: RevDbRow[]): CustomizationView[] {
    const byEntry = new Map<number, CustomizationRevisionView[]>();
    for (const r of revs) {
      const list = byEntry.get(r.customization_id) ?? [];
      list.push({
        id: r.id,
        revision: r.revision,
        commit: r.commit_author !== null && r.commit_date !== null
          ? {
              author: r.commit_author,
              date: new Date(r.commit_date).toISOString(),
              message: r.commit_message ?? '',
            }
          : null,
      });
      byEntry.set(r.customization_id, list);
    }
    return entries.map((e) => ({
      id: e.id,
      customId: e.custom_id,
      models: e.models ?? [],
      customDate: e.custom_date,
      summary: e.summary,
      category: e.category,
      customer: e.customer,
      status: e.status,
      releaseConfirmBy: e.release_confirm_by,
      releasePublishBy: e.release_publish_by,
      releaseFirmware: e.release_firmware,
      releaseDate: e.release_date,
      docFiles: e.docs_count ?? 0,
      createdAt: new Date(e.created_at).toISOString(),
      updatedAt: new Date(e.updated_at).toISOString(),
      revisions: byEntry.get(e.id) ?? [],
    }));
}
