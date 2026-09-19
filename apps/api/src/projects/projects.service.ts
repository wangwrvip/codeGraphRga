import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import {
  CERT_MAX_BYTES,
  createCredentialCipher,
  isValidSlug,
  loadPlatformConfig,
  maskUsername,
  type CipherTriple,
  type ProjectViewDto,
} from '@kb/shared';
import type { ProjectEntity } from '@kb/db';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { maskHookToken } from '../hooks/hook-token';
import { toProjectView } from './projects.view';
import { clampWatchIntervalSec, type CreateProjectDto, type SvnCredentialsDto, type UpdateProjectDto } from './dto';

@Injectable()
export class ProjectsService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** api 加密 / worker 解密：明文只活在调用栈内。返回密码 blob 三元组（用户名+密码成对），匿名/仅证书返回 null。
   *  M-1：username/password 必须成对提供（blob 结构如此；部分更新会静默丢失用户名，故显式 400）。 */
  private preparePasswordCred(c: SvnCredentialsDto | undefined | null): { triple: CipherTriple; masked: string | null } | null {
    if (!c || (c.username === undefined && c.password === undefined)) return null;
    if (!c.username || !c.password) {
      throw new BadRequestException('username 与 password 必须成对提供（仅证书认证可不填用户名密码）');
    }
    const cipher = this.cipherOrThrow();
    return {
      triple: cipher.encrypt(JSON.stringify({ username: c.username ?? '', password: c.password ?? '' })),
      masked: maskUsername(c.username),
    };
  }

  /** 证书三元组；校验 PEM 格式与 100KB 上限 */
  private prepareCert(c: SvnCredentialsDto | undefined | null): CipherTriple | null {
    if (!c?.certPem) return null;
    if (!c.certPem.includes('BEGIN')) throw new BadRequestException('证书必须是 PEM 格式（含 BEGIN 行）');
    if (Buffer.byteLength(c.certPem, 'utf8') > CERT_MAX_BYTES) throw new BadRequestException('证书超过 100KB 上限');
    return this.cipherOrThrow().encrypt(c.certPem);
  }

  private cipherOrThrow() {
    const cfg = loadPlatformConfig(process.cwd());
    if (!cfg.masterKey) {
      throw new BadRequestException(
        '未配置 KB_MASTER_KEY，无法保存凭据。生成：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"',
      );
    }
    return createCredentialCipher(cfg.masterKey);
  }

  async list(): Promise<ProjectViewDto[]> {
    const rows = await this.ds.query(
      `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id ORDER BY p.id`,
    );
    const cfg = loadPlatformConfig(process.cwd());
    return rows.map((r: Record<string, unknown>) => this.toViewRow(r, cfg.productsRoot));
  }

  async get(id: number): Promise<ProjectViewDto> {
    const rows = await this.ds.query(
      `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id WHERE p.id=$1`, [id],
    );
    if (!rows[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    return this.toViewRow(rows[0], loadPlatformConfig(process.cwd()).productsRoot);
  }

  async create(dto: CreateProjectDto): Promise<ProjectViewDto> {
    if (!isValidSlug(dto.slug)) throw new BadRequestException('slug 不符合 kebab-case 规范');
    const products = await this.ds.query('SELECT id FROM products WHERE slug=$1', [dto.productSlug]);
    if (!products[0]) throw new BadRequestException(`产品 ${dto.productSlug} 不存在`);
    const cred = this.preparePasswordCred(dto.credentials);
    const cert = this.prepareCert(dto.credentials);
    try {
      const inserted = await this.ds.query(
        `INSERT INTO projects (product_id, slug, name, svn_url, cred_enc, cred_iv, cred_tag, cred_username_masked,
           has_cert, cert_enc, cert_iv, cert_tag, status, index_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'creating','pending') RETURNING id`,
        [products[0].id, dto.slug, dto.name, dto.svnUrl,
         cred?.triple.enc ?? null, cred?.triple.iv ?? null, cred?.triple.tag ?? null, cred?.masked ?? null,
         !!cert, cert?.enc ?? null, cert?.iv ?? null, cert?.tag ?? null],
      );
      return await this.get(inserted[0].id);
    } catch (e) {
      if (String((e as Error).message).includes('duplicate key')) throw new HttpException('项目 slug 已存在', HttpStatus.CONFLICT);
      throw e;
    }
  }

  async update(id: number, dto: UpdateProjectDto): Promise<ProjectViewDto> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (v: unknown, col: string) => { params.push(v); sets.push(`${col}=$${params.length}`); };

    if (dto.name !== undefined) push(dto.name, 'name');
    if (dto.svnUrl !== undefined) push(dto.svnUrl, 'svn_url');

    if (dto.credentials !== undefined) {
      if (dto.credentials === null) {
        // 清除凭据 → 回匿名
        for (const col of ['cred_enc', 'cred_iv', 'cred_tag', 'cred_username_masked', 'cert_enc', 'cert_iv', 'cert_tag']) {
          push(null, col);
        }
        sets.push('has_cert=false');
      } else {
        const cred = this.preparePasswordCred(dto.credentials);
        if (cred) {
          push(cred.triple.enc, 'cred_enc');
          push(cred.triple.iv, 'cred_iv');
          push(cred.triple.tag, 'cred_tag');
          push(cred.masked, 'cred_username_masked');
        }
        const cert = this.prepareCert(dto.credentials);
        if (cert) {
          push(true, 'has_cert');
          push(cert.enc, 'cert_enc');
          push(cert.iv, 'cert_iv');
          push(cert.tag, 'cert_tag');
        }
      }
    }

    // —— 项目级配置（T22 追加；上面的既有分支一字未动） ——
    // 一律用 `!== undefined` 判断：`null` 是**有语义的取值**（回落全局默认 / 清除），不是「未提供」。
    if (dto.watchIntervalSec !== undefined) {
      // 钳位后再落库：与 worker 读入时的钳位同区间，保证「响应回显的值 = 实际生效的值」
      push(dto.watchIntervalSec === null ? null : clampWatchIntervalSec(dto.watchIntervalSec), 'watch_interval_sec');
    }
    if (dto.quietHours !== undefined) push(dto.quietHours === null ? null : JSON.stringify(dto.quietHours), 'quiet_hours');
    if (dto.autoReview !== undefined) push(dto.autoReview, 'auto_review');
    if (dto.defaultReviewerIds !== undefined) push(dto.defaultReviewerIds, 'default_reviewer_ids');
    if (dto.reviewTimeoutHours !== undefined) push(dto.reviewTimeoutHours, 'review_timeout_hours');
    if (dto.reviewEscalateHours !== undefined) push(dto.reviewEscalateHours, 'review_escalate_hours');
    if (dto.aiReviewEnabled !== undefined) push(dto.aiReviewEnabled, 'ai_review_enabled');
    if (dto.aiEngine !== undefined) push(dto.aiEngine, 'ai_engine');
    if (dto.llmSummaryEnabled !== undefined) push(dto.llmSummaryEnabled, 'llm_summary_enabled');
    if (dto.hookToken !== undefined) {
      if (dto.hookToken === null) {
        // 清除：三列与掩码一并置空 ⇒ hook 端点回到「未配置」（404）
        for (const col of ['hook_token_enc', 'hook_token_iv', 'hook_token_tag', 'hook_token_masked']) push(null, col);
      } else {
        // 明文只在调用栈内：加密后即弃，掩码在写入口算好存列（响应侧只读掩码列，不回读密文）
        const triple = this.cipherOrThrow().encrypt(dto.hookToken);
        push(triple.enc, 'hook_token_enc');
        push(triple.iv, 'hook_token_iv');
        push(triple.tag, 'hook_token_tag');
        push(maskHookToken(dto.hookToken), 'hook_token_masked');
      }
    }

    if (!sets.length) throw new BadRequestException('无可更新字段');
    params.push(id);
    const r = await this.ds.query(`UPDATE projects SET ${sets.join(', ')} WHERE id=$${params.length} RETURNING id`, params);
    if (!r[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    return this.get(id);
  }

  /** 行（snake_case SQL 结果）→ camelCase 实体形状 → 视图 */
  private toViewRow(r: Record<string, unknown>, productsRoot: string): ProjectViewDto {
    const p = {
      id: r.id,
      slug: r.slug,
      name: r.name,
      svnUrl: r.svn_url,
      credEnc: r.cred_enc ?? null,
      credUsernameMasked: r.cred_username_masked ?? null,
      hasCert: r.has_cert,
      status: r.status,
      indexStatus: r.index_status,
      lastSyncedRev: r.last_synced_rev ?? null,
      errorMsg: r.error_msg ?? null,
      // —— 项目级配置（T22） ——
      watchIntervalSec: r.watch_interval_sec ?? null,
      quietHours: (r.quiet_hours ?? null) as ProjectEntity['quietHours'],
      autoReview: r.auto_review,
      defaultReviewerIds: (r.default_reviewer_ids ?? null) as number[] | null,
      reviewTimeoutHours: r.review_timeout_hours ?? null,
      reviewEscalateHours: r.review_escalate_hours ?? null,
      aiReviewEnabled: r.ai_review_enabled,
      aiEngine: r.ai_engine,
      llmSummaryEnabled: r.llm_summary_enabled,
      hookTokenMasked: (r.hook_token_masked ?? null) as string | null,
    } as ProjectEntity;
    return toProjectView(p, r.product_slug as string, productsRoot);
  }
}
