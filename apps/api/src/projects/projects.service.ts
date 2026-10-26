import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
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
import { P12Error, isOpensslMissing, prepareClientCertP12, type SvnAuth } from '@kb/svn-client';
import { parseCredBlob, writeAudit } from '@kb/kb-core';
import type { Viewer } from '@kb/kb-core';
import type { ProjectEntity } from '@kb/db';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { maskHookToken } from '../hooks/hook-token';
import { toProjectView } from './projects.view';
import { sameIdSet, syncReviewerSubscriptionsSafe } from './reviewer-subscriptions';
import { clampWatchIntervalSec, type CreateProjectDto, type SvnCredentialsDto, type UpdateProjectDto } from './dto';
import type { SessionUser } from '../auth/sessions.guard';
import { normalizeModels } from '../customizations/customizations.service';

/** update 路径读回的既有凭据存储（含旧存储形态的独立证书三元组） */
interface ExistingCredRow {
  cred_enc: string | null; cred_iv: string | null; cred_tag: string | null;
  has_cert: boolean; cert_enc: string | null; cert_iv: string | null; cert_tag: string | null;
}

/** prepareCred 的产物：单三元组 blob + 两个回显布尔（列存布尔，回显路径不解密）+ p12 转换标记 */
interface PreparedCred {
  triple: CipherTriple;
  masked: string | null;
  hasCert: boolean;
  hasClientCert: boolean;
  /** 本次上传的 p12 发生了 RC2→AES-256 转换（用于 create/update 写 p12-convert 审计） */
  converted: boolean;
}

/**
 * 基础设施字段（project-admin-delegation design §3）：仅 admin 可改，集中常量单一来源。
 * **向前兼容规则**：未来 PATCH 新增管理字段默认进本清单，显式委托才移出——
 * 防止新字段自动向项目管理员开放。
 */
export const INFRA_FIELDS = ['name', 'svnUrl', 'credentials', 'hookToken', 'disabled', 'disabledReason', 'models'] as const;

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /**
   * api 加密 / worker 解密：明文只活在调用栈内。mTLS 起凭据收敛为**单三元组 blob**
   * {username,password,caPem,clientCertP12Base64,clientCertPassword}，不再把证书分开存
   * （旧 cert_* 三元组保留为兼容读）。返回 null 表示「无可写凭据」（创建=匿名；更新=保持原状）。
   *
   * 更新语义是**合并**而非整体替换：请求里未提供的字段沿用存量（解密旧 blob 后叠加），
   * 大字段（caPem/p12）传空串表示清除——「只换证书不掉用户名密码」与既有部分更新语义一致。
   */
  private async prepareCred(
    c: SvnCredentialsDto | undefined | null,
    existingRow?: ExistingCredRow | null,
  ): Promise<PreparedCred | null> {
    // 先解密存量（含旧存储形态折算：证书在独立三元组的行，读作 caPem 并入 blob，实现懒迁移）
    let existing: SvnAuth | null = null;
    if (existingRow?.cred_enc) {
      const cipher = this.cipherOrThrow();
      existing = parseCredBlob(cipher.decrypt({
        enc: existingRow.cred_enc, iv: existingRow.cred_iv as string, tag: existingRow.cred_tag as string,
      }));
      if (!existing.caPem && existingRow.has_cert && existingRow.cert_enc) {
        existing.caPem = cipher.decrypt({
          enc: existingRow.cert_enc, iv: existingRow.cert_iv as string, tag: existingRow.cert_tag as string,
        });
      }
    }
    const { blob, p12Converted } = await this.buildCredBlob(c, existing);
    if (!blob) return null;
    const cipher = this.cipherOrThrow();
    return {
      // JSON.stringify 丢弃 undefined 字段 ⇒ blob 只含已配置项，parseCredBlob 按缺省还原
      triple: cipher.encrypt(JSON.stringify(blob)),
      masked: blob.username ? maskUsername(blob.username) : null,
      hasCert: !!blob.caPem,
      hasClientCert: !!blob.clientCertP12Base64,
      converted: p12Converted,
    };
  }

  /**
   * 请求字段 + 存量 → 明文 blob（校验/合并 + 新上传 p12 的探测转换，不加密）。
   * 全部为空 → blob null。返回 p12Converted 标记本次是否发生 RC2→AES-256 转换。
   * 边界：存量 p12（请求未带新 p12）不触碰——prepareClientCertP12 只在新上传分支调用。
   */
  private async buildCredBlob(
    c: SvnCredentialsDto | undefined | null,
    existing: SvnAuth | null,
  ): Promise<{ blob: SvnAuth | null; p12Converted: boolean }> {
    if (!c) return { blob: null, p12Converted: false };
    // 旧字段名显式拒绝：悄悄忽略会让老调用方「以为存上了证书」而实际没有
    if ((c as Record<string, unknown>).certPem !== undefined) {
      throw new BadRequestException('certPem 字段已改名 caPem（信任的服务端 CA 证书链）');
    }
    // M-1：username/password 必须成对提供（部分更新会静默丢失用户名，故显式 400）
    if ((c.username !== undefined || c.password !== undefined) && (!c.username || !c.password)) {
      throw new BadRequestException('username 与 password 必须成对提供（仅证书认证可不填用户名密码）');
    }
    let caPem = existing?.caPem;
    if (c.caPem !== undefined) {
      if (c.caPem === '') caPem = undefined;   // 空串=清除
      else {
        if (!c.caPem.includes('BEGIN')) throw new BadRequestException('CA 证书必须是 PEM 格式（含 BEGIN 行）');
        if (Buffer.byteLength(c.caPem, 'utf8') > CERT_MAX_BYTES) throw new BadRequestException('CA 证书超过 100KB 上限');
        caPem = c.caPem;
      }
    }
    let p12Converted = false;
    let clientCertP12Base64 = existing?.clientCertP12Base64;
    if (c.clientCertP12Base64 !== undefined) {
      if (c.clientCertP12Base64 === '') clientCertP12Base64 = undefined;   // 空串=清除（不触发转换）
      else {
        // base64 严格性：Buffer.from 宽容解码（非法字符直接忽略），须回读比对防「看似合法实则残缺」
        const normalized = c.clientCertP12Base64.replace(/\s+/g, '');
        const decoded = Buffer.from(normalized, 'base64');
        if (decoded.length === 0 || decoded.toString('base64') !== normalized) {
          throw new BadRequestException('clientCertP12Base64 不是合法的 base64');
        }
        if (decoded.length > CERT_MAX_BYTES) throw new BadRequestException('客户端证书超过 100KB 上限（按解码后大小）');
        clientCertP12Base64 = normalized;   // 兜底=原样（openssl 缺失降级时保持此值）
        // 探测/转换用的密码 = 将来落库的合并值（本次提交优先，缺省沿用存量）——
        // 与下方 clientCertPassword 合并逻辑保持同一语义
        const effectivePassword = c.clientCertPassword !== undefined
          ? c.clientCertPassword : existing?.clientCertPassword;
        try {
          const prepared = await prepareClientCertP12(decoded, effectivePassword);
          clientCertP12Base64 = prepared.buffer.toString('base64');
          p12Converted = prepared.converted;
        } catch (e) {
          if (e instanceof P12Error) throw new BadRequestException(e.message);   // 统一文案，不细分原因
          if (isOpensslMissing(e)) {
            // 弱环境不挡上传：warn + 原样入库（维持「上传不深检」旧行为，失败留给同步期暴露）
            this.logger.warn('openssl CLI 不可用（ENOENT）：客户端证书 p12 未探测/转换，原样入库');
          } else throw e;
        }
      }
    }
    let clientCertPassword = existing?.clientCertPassword;
    if (c.clientCertPassword !== undefined) {
      if (Buffer.byteLength(c.clientCertPassword, 'utf8') > 256) throw new BadRequestException('客户端证书密码超过 256 字符上限');
      clientCertPassword = c.clientCertPassword;   // 允许空串（无密码的 p12）
    }
    const blob: SvnAuth = {
      username: c.username ?? existing?.username,
      password: c.password ?? existing?.password,
      caPem,
      // 密码依附于 p12 存在：没有 p12（新没传、旧也没有）时丢弃，避免存出永远用不上的明文密码
      clientCertP12Base64,
      clientCertPassword: clientCertP12Base64 ? clientCertPassword : undefined,
    };
    const hasAny = blob.username !== undefined || blob.password !== undefined
      || blob.caPem !== undefined || blob.clientCertP12Base64 !== undefined;
    return { blob: hasAny ? blob : null, p12Converted };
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

  /** group-project-access：viewer 为 user 时只回名单命中项目（design §4.2）；
   *  不传或 admin 恒全量（admin 控制器调用处不传）。 */
  async list(viewer?: Viewer): Promise<ProjectViewDto[]> {
    const rows = viewer && viewer.role !== 'admin'
      ? await this.ds.query(
        `SELECT p.*, pr.slug AS product_slug FROM projects p
         JOIN products pr ON pr.id = p.product_id
         JOIN project_user_access pua ON pua.project_id = p.id AND pua.user_id = $1
         ORDER BY p.id`,
        [viewer.id],
      )
      : await this.ds.query(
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
    const cred = await this.prepareCred(dto.credentials);
    try {
      const inserted = await this.ds.query(
        `INSERT INTO projects (product_id, slug, name, svn_url, cred_enc, cred_iv, cred_tag, cred_username_masked,
           has_cert, has_client_cert, status, index_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'creating','pending') RETURNING id`,
        [products[0].id, dto.slug, dto.name, dto.svnUrl,
         cred?.triple.enc ?? null, cred?.triple.iv ?? null, cred?.triple.tag ?? null, cred?.masked ?? null,
         cred?.hasCert ?? false, cred?.hasClientCert ?? false],
      );
      // 信息性标记（业务写之后、非事务）：detail 只有 op 一个键——不含任何凭据材料
      if (cred?.converted) await writeAudit(this.ds, inserted[0].id, 'cred', 'ok', { op: 'p12-convert' });
      return await this.get(inserted[0].id);
    } catch (e) {
      if (String((e as Error).message).includes('duplicate key')) throw new HttpException('项目 slug 已存在', HttpStatus.CONFLICT);
      throw e;
    }
  }

  async update(id: number, dto: UpdateProjectDto, actor: SessionUser): Promise<ProjectViewDto> {
    // 字段分级前置闸（design §3）：非 admin 提交任一基础设施字段 → 403 整体拒绝，零部分落库
    // （先于任何 SET 构造与查库）。文案与 RolesGuard 一致；名单外用户已被守卫 404 同形先行拦截，
    // 这里的 403 只落在「名单内、知道项目存在」的项目管理员身上——无需伪装成 404。
    if (actor.role !== 'admin' && INFRA_FIELDS.some((f) => (dto as Record<string, unknown>)[f] !== undefined)) {
      throw new HttpException('需要管理员权限', HttpStatus.FORBIDDEN);
    }
    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (v: unknown, col: string) => { params.push(v); sets.push(`${col}=$${params.length}`); };

    if (dto.name !== undefined) push(dto.name, 'name');
    // —— customization-entry：设备型号登记（admin-only；INFRA_FIELDS 前置闸已拦非 admin）——
    // 空数组 = 清空登记（回到「未登记」，型号不再出现在录入页下拉）；非空走台账同款归一（≤50 项）
    if (dto.models !== undefined) {
      push(dto.models.length === 0 ? [] : normalizeModels(dto.models, '项目型号', 50), 'models');
    }
    if (dto.svnUrl !== undefined) push(dto.svnUrl, 'svn_url');

    let cred: PreparedCred | null = null;
    if (dto.credentials !== undefined) {
      if (dto.credentials === null) {
        // 清除凭据 → 回匿名（连同旧存储形态的独立证书三元组与两个回显布尔一并清）
        for (const col of ['cred_enc', 'cred_iv', 'cred_tag', 'cred_username_masked', 'cert_enc', 'cert_iv', 'cert_tag']) {
          push(null, col);
        }
        sets.push('has_cert=false', 'has_client_cert=false');
      } else {
        // 合并语义需要先读回存量 blob（含旧 cert_* 三元组折算，见 prepareCred）
        const rows = await this.ds.query(
          `SELECT cred_enc, cred_iv, cred_tag, has_cert, cert_enc, cert_iv, cert_tag FROM projects WHERE id=$1`, [id],
        );
        cred = await this.prepareCred(dto.credentials, rows[0] ?? null);
        if (cred) {
          push(cred.triple.enc, 'cred_enc');
          push(cred.triple.iv, 'cred_iv');
          push(cred.triple.tag, 'cred_tag');
          push(cred.masked, 'cred_username_masked');
          push(cred.hasCert, 'has_cert');
          push(cred.hasClientCert, 'has_client_cert');
          // 旧存储形态收敛：证书材料已折进 blob（或本就没配），独立三元组清空——凭据只留一个密文源
          push(null, 'cert_enc');
          push(null, 'cert_iv');
          push(null, 'cert_tag');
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
    // project-disable：停用用**裸表达式**（幂等的来源在 SQL 里，不依赖应用层判断）——
    // 重复停用不刷新时刻（COALESCE），恢复直接置 NULL。注意停用分支不 push 参数，
    // 因此下方的 `params.push(id)` 与 `$${params.length}` 序号仍自洽。
    if (dto.disabled !== undefined) {
      if (dto.disabled) sets.push('disabled_at = COALESCE(disabled_at, now())');
      else push(null, 'disabled_at');
    }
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
    // 记录旧名单（仅当本请求带 defaultReviewerIds）：null 与 [] 语义不同，读原列而非 DTO 缺省
    const oldIds = dto.defaultReviewerIds !== undefined
      ? ((((await this.ds.query(`SELECT default_reviewer_ids FROM projects WHERE id=$1`, [id]))[0] ??
          {}) as { default_reviewer_ids?: number[] | null }).default_reviewer_ids ?? null)
      : undefined;
    // 记录旧停用态（仅当本请求带 disabled）：审计只在**状态真变**时写入（见下方 disabledChanged）。
    // 与 oldIds 同型：`undefined` = 本请求未带该字段，`null` = 启用中——两者不能混用假值判断。
    const oldDisabledAt = dto.disabled === undefined
      ? undefined
      : ((((await this.ds.query(`SELECT disabled_at FROM projects WHERE id=$1`, [id]))[0] ??
          {}) as { disabled_at?: Date | null }).disabled_at ?? null);
    const r = await this.ds.query(`UPDATE projects SET ${sets.join(', ')} WHERE id=$${params.length} RETURNING id`, params);
    if (!r[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    // 信息性标记（业务写之后、非事务）：detail 只有 op 一个键——不含任何凭据材料
    if (cred?.converted) await writeAudit(this.ds, id, 'cred', 'ok', { op: 'p12-convert' });
    // 审计只在**状态真变**时落库：规格 Scenario「停用与恢复幂等」要求「不产生重复副作用」。
    // 此前按 `dto.disabled !== undefined` 门控 ⇒ 重复停用会再落一条 disable、对启用中项目 PATCH
    // `{disabled:false}` 会落一条**虚假**的 restore（什么都没发生）。响应语义不变（恒 200 + 回显）。
    // 残留（已知）：预读与 UPDATE 非同事务 ⇒ 两个**并发**同值 PATCH 仍可能各写一条；顺序重试已消除。
    const disabledChanged = oldDisabledAt !== undefined
      && (dto.disabled ? oldDisabledAt === null : oldDisabledAt !== null);
    if (disabledChanged) {
      // detail 白名单：{action, actor[, reason]}——绝不含凭据材料（Global Constraints）
      await writeAudit(this.ds, id, 'project-admin', 'ok', {
        action: dto.disabled ? 'disable' : 'restore',
        actor: { id: actor.id, username: actor.username, role: actor.role },
        ...(dto.disabled && dto.disabledReason ? { reason: dto.disabledReason } : {}),
      });
    }
    if (oldIds !== undefined && dto.defaultReviewerIds !== undefined && !sameIdSet(oldIds, dto.defaultReviewerIds)) {
      // null（清除名单）与 [] 对订阅的净效果一致：目标集为空 ⇒ 传 []，仅变更检测用 sameIdSet 区分
      await syncReviewerSubscriptionsSafe(this.ds, id, dto.defaultReviewerIds ?? [], 'list');
    }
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
      hasClientCert: r.has_client_cert,
      status: r.status,
      indexStatus: r.index_status,
      lastSyncedRev: r.last_synced_rev ?? null,
      errorMsg: r.error_msg ?? null,
      // —— 项目级配置（T22） ——
      watchIntervalSec: r.watch_interval_sec ?? null,
      disabledAt: (r.disabled_at ?? null) as Date | null,   // snake→camel 手工映射：漏了这行 p.disabledAt 恒为 undefined
      models: (r.models ?? []) as string[],   // customization-entry：登记的设备型号（空数组=未登记）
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
