import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SessionUser } from '../auth/sessions.guard';
import type { CustomizationDocView } from '@kb/shared';
import {
  CustomizationsService, groupCustomizationViews, type CustomizationView, type DocDownload, type EntryDbRow, type RevDbRow, type StagedUpload,
} from '../customizations/customizations.service';

export interface EntryModelOption { model: string; projectId: number; projectName: string }
export interface MyCustomizationView extends CustomizationView { projectId: number; projectName: string }

/**
 * 定制录入员面（customization-entry）：型号→项目解析 + 归属注入。
 * 条目创建/编辑**全部委托** CustomizationsService（归一/三元组 409/停用 409/审计 via:'entry'），
 * 不复制任何归一与创建逻辑（design 决策 4）。
 */
@Injectable()
export class CustomizationEntryService {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly ledger: CustomizationsService,
  ) {}

  /** 下拉数据：跨项目聚合 · 排停用 · 同名型号多行（带项目名消歧）· 按型号+项目名排序 */
  async listModels(): Promise<EntryModelOption[]> {
    const rows = (await this.ds.query(
      `SELECT p.id, p.name, p.slug, p.models, pr.slug AS product_slug
       FROM projects p JOIN products pr ON pr.id = p.product_id
       WHERE p.disabled_at IS NULL AND p.models <> '{}'`,
    )) as Array<{ id: number; name: string; slug: string; models: string[]; product_slug: string }>;
    return rows
      .flatMap((p) => p.models.map((model) => ({ model, projectId: p.id, projectName: p.name })))
      .sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : a.projectName < b.projectName ? -1 : 1));   // 码点序（确定性，大写在前），不用 localeCompare（区域感知且大小写不敏感）
  }

  /** 创建：型号→项目解析后委托台账 createAs（写 created_by）。
   *  解析查询**不排停用**（delta spec「命中项目停用 → 409」）：停用命中交给 createAs 的 assertWritable 报 409。 */
  async create(body: unknown, actor: SessionUser): Promise<MyCustomizationView> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('定制条目必须是对象');
    const r = body as Record<string, unknown>;
    const model = typeof r.model === 'string' ? r.model.trim() : '';
    if (!model) throw new BadRequestException('型号不能为空');
    const wanted = r.projectId === undefined || r.projectId === null ? null : Number(r.projectId);

    const hits = (await this.ds.query(
      `SELECT id, name FROM projects WHERE $1 = ANY(models)`,
      [model],
    )) as Array<{ id: number; name: string }>;
    if (hits.length === 0) throw new BadRequestException('型号未登记，请联系管理员在型号配置页登记');
    let target = hits[0];
    if (hits.length > 1 || wanted !== null) {
      if (wanted === null) throw new BadRequestException('该型号登记在多个项目，请带 projectId 消歧');
      const hit = hits.find((h) => h.id === wanted);
      if (!hit) throw new BadRequestException('该型号未登记在指定项目');
      target = hit;
    }
    const { model: _m, projectId: _p, ...rest } = r;
    const view = await this.ledger.createAs(target.id, { ...rest, models: [model] }, actor);
    return { ...view, projectId: target.id, projectName: target.name };
  }

  /** 我的条目：created_by=自己，跨项目附项目名（admin 用全局面同样只看自己创建的——design 决策 3） */
  async mine(actor: SessionUser): Promise<MyCustomizationView[]> {
    const entries = (await this.ds.query(
      `SELECT c.id, c.project_id, p.name AS project_name, c.custom_id, c.models,
              to_char(c.custom_date,'YYYY-MM-DD') AS custom_date, c.summary, c.category, c.customer, c.status,
              c.release_confirm_by, c.release_publish_by, c.release_firmware,
              to_char(c.release_date,'YYYY-MM-DD') AS release_date, c.doc_links, c.created_at, c.updated_at,
              coalesce(dc.n, 0) AS docs_count
       FROM customizations c JOIN projects p ON p.id = c.project_id
       LEFT JOIN (SELECT customization_id, count(*)::int AS n FROM customization_docs GROUP BY 1) dc ON dc.customization_id = c.id
       WHERE c.created_by = $1 ORDER BY c.id DESC`,
      [actor.id],
    )) as Array<EntryDbRow & { project_id: number; project_name: string }>;
    if (entries.length === 0) return [];
    const revs = (await this.ds.query(
      `SELECT r.id, r.customization_id, r.revision, cm.author AS commit_author, cm.commit_date, cm.message AS commit_message
       FROM customization_revisions r LEFT JOIN commits cm ON cm.project_id = r.project_id AND cm.revision = r.revision
       WHERE r.customization_id = ANY($1) ORDER BY r.revision`,
      [entries.map((e) => e.id)],
    )) as RevDbRow[];
    // 读面不闸停用（同项目侧 GET 口径）：停用项目的既有条目照回，编辑时由 update 的 assertWritable 报 409
    return entries.flatMap((e) => {
      const [view] = groupCustomizationViews([e], revs.filter((rv) => rv.customization_id === e.id));
      return view ? [{ ...view, projectId: e.project_id, projectName: e.project_name }] : [];
    });
  }

  /** 编辑边界：仅 created_by=自己的条目；他人/存量 NULL/不存在 → 404 同形（防枚举）。
   *  编辑不改 project_id；model 是全量字段之一（spec「复用全量字段与归一校验」）。 */
  async updateOwn(cid: number, body: unknown, actor: SessionUser): Promise<MyCustomizationView> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('定制条目必须是对象');
    const r = body as Record<string, unknown>;
    const rows = (await this.ds.query(
      `SELECT c.id, c.project_id, p.name AS project_name
       FROM customizations c JOIN projects p ON p.id = c.project_id
       WHERE c.id = $1 AND c.created_by = $2`,
      [cid, actor.id],
    )) as Array<{ id: number; project_id: number; project_name: string }>;
    const own = rows[0];
    if (!own) throw new NotFoundException('定制条目不存在');
    const { model, projectId: _p, ...rest } = r;
    const payload = { ...rest, models: [model] };
    const view = await this.ledger.update(own.project_id, cid, payload, actor, 'entry');
    return { ...view, projectId: own.project_id, projectName: own.project_name };
  }

  // ---------- customization-docs：薄委托（created_by 边界/停用 409/审计 via:'entry' 全在台账 service）----------
  docUpload(cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView> {
    return this.ledger.docUploadEntry(cid, staged, actor);
  }
  docList(cid: number, actor: SessionUser): Promise<CustomizationDocView[]> {
    return this.ledger.docListEntry(cid, actor);
  }
  docDownload(cid: number, actor: SessionUser, docId: number): Promise<DocDownload> {
    return this.ledger.docDownloadEntry(cid, actor, docId);
  }
  docDelete(cid: number, actor: SessionUser, docId: number): Promise<void> {
    return this.ledger.docDeleteEntry(cid, actor, docId);
  }
}
