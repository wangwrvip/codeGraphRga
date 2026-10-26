import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { SubscriptionEntity } from '@kb/db';
import { canAccess, type Viewer } from '@kb/kb-core';
import { CHANNEL_KINDS, isValidPattern, type ChannelKind } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/** 订阅的一条（含项目/产品展示字段，前端列表直接可用） */
export interface SubscriptionView {
  id: number;
  projectId: number;
  productSlug: string;
  projectSlug: string;
  projectName: string;
  pathPattern: string;
}

/**
 * 用户在某渠道上的投递地址。
 *
 * `address` 是**用户自己填的**投递标识（企微 userid / 钉钉手机号 / 邮箱），回显给本人是编辑所需；
 * 除此之外**没有第二个字段**——不得借这张表把任何凭据/内部列带出去。
 * `maskedAddress` 给「不确定要不要露全文」的场景（前端列表默认展示它）。
 */
export interface PrefView {
  kind: ChannelKind;
  address: string;
  maskedAddress: string;
}

/** 与 `user_notify_prefs.address` 的列宽一致（VARCHAR(256)）：超长在写入前拦掉，避免 500 */
const MAX_ADDRESS = 256;

/**
 * 地址打码：邮箱保留域名只打码本地部分；其余保留首尾各 2 位。过短（≤4）一律整体打码——
 * 短值打码后仍能反推原文，等于没打码。
 */
export function maskAddress(address: string): string {
  if (!address) return '';
  const at = address.indexOf('@');
  if (at > 0) return `${address.slice(0, at).slice(0, 2)}***${address.slice(at)}`;
  return address.length <= 4 ? '***' : `${address.slice(0, 2)}***${address.slice(-2)}`;
}

/** 唯一约束冲突（pg 23505）。typeorm 会包一层 QueryFailedError，code 可能在自身或 driverError 上 */
function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; driverError?: { code?: string } };
  return (err?.code ?? err?.driverError?.code) === '23505';
}

/**
 * 订阅与用户通知偏好（design §3.3）。**每个方法都以 userId 为第一个入参**，且 userId 只由调用方
 * 从 `req.session.userId` 取——本服务不接受任何来自请求体的用户维度，越权防线在控制器收口。
 *
 * 归属语义：`remove` 用 `WHERE id=$1 AND user_id=$2` 一条语句完成「查 + 删」，他人订阅表现为
 * 影响 0 行 → 404。**不先查再删**：先查会把「存在但不是你的」与「不存在」在时序/日志上区分开，
 * 而 404 的目的正是不泄露存在性。
 */
@Injectable()
export class SubscriptionsService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async listMine(userId: number, viewer?: Viewer): Promise<SubscriptionView[]> {
    const rows = (await (viewer && viewer.role !== 'admin'
      ? this.ds.query(
        `SELECT s.id, s.project_id, s.path_pattern,
                p.slug AS project_slug, p.name AS project_name, pr.slug AS product_slug
         FROM subscriptions s
         JOIN projects p ON p.id = s.project_id
         JOIN products pr ON pr.id = p.product_id
         JOIN project_user_access pua ON pua.project_id = s.project_id AND pua.user_id = $2
        WHERE s.user_id=$1
        ORDER BY s.id`,
        [userId, viewer.id],
      )
      : this.ds.query(
        `SELECT s.id, s.project_id, s.path_pattern,
                p.slug AS project_slug, p.name AS project_name, pr.slug AS product_slug
         FROM subscriptions s
         JOIN projects p ON p.id = s.project_id
         JOIN products pr ON pr.id = p.product_id
        WHERE s.user_id=$1
        ORDER BY s.id`,
        [userId],
      ))) as Array<{
      id: number;
      project_id: number;
      path_pattern: string;
      project_slug: string;
      project_name: string;
      product_slug: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      productSlug: r.product_slug,
      projectSlug: r.project_slug,
      projectName: r.project_name,
      pathPattern: r.path_pattern,
    }));
  }

  /**
   * pathPattern 省略/空串 = 订阅整个项目；非法 pattern → 400。
   *
   * 拒绝面与匹配器（`@kb/shared` 的 `isValidPattern`）**同源**，其中 `**` 组数上限是 N-4 的
   * 可用性防线：本端点对任何登录用户开放，而通知与评审 worker 都是 `concurrency: 1`，
   * 一条深回溯 pattern 就能让所有人的通知与评审路由停摆。
   */
  async add(userId: number, projectId: number, pathPattern?: string, viewer?: Viewer): Promise<{ id: number }> {
    if (!Number.isInteger(projectId) || projectId <= 0) throw new BadRequestException('缺少或非法的 projectId');
    const pattern = typeof pathPattern === 'string' ? pathPattern.trim() : '';
    if (!isValidPattern(pattern)) {
      throw new BadRequestException(
        '路径 pattern 非法：不支持 { } [ ] 与首尾空格，不得含 . / .. 段，** 最多 4 组，长度上限 512',
      );
    }
    await this.assertProject(projectId);

    // group-project-access：项目不可见与不存在同形 404（硬约束 2）
    if (viewer && viewer.role !== 'admin' && !(await canAccess(this.ds, viewer, projectId))) {
      throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    }

    try {
      const rows = (await this.ds.query(
        `INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,$3) RETURNING id`,
        [userId, projectId, pattern],
      )) as Array<{ id: number }>;
      return { id: rows[0].id };
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpException('该项目下已订阅相同路径', HttpStatus.CONFLICT);
      throw e;
    }
  }

  /**
   * 非本人（或不存在）→ 404（不泄露存在性）。
   *
   * 用 repository 的 delete 而不是裸 SQL：typeorm 的裸 `query()` 对 **UPDATE/DELETE** 一律返回
   * `[rows, rowCount]` 二元组（`raw.command` 分支，见 PostgresQueryRunner），`rows.length` 恒为 2，
   * 「不是你的」会被当成「删掉了」→ 越权删除静默成功。repository 的 `affected` 没有这个歧义。
   */
  async remove(userId: number, id: number): Promise<void> {
    const result = await this.ds.getRepository(SubscriptionEntity).delete({ id, userId });
    if (!result.affected) throw new HttpException('订阅不存在', HttpStatus.NOT_FOUND);
  }

  async listPrefs(userId: number): Promise<PrefView[]> {
    const rows = (await this.ds.query(
      `SELECT kind, address FROM user_notify_prefs WHERE user_id=$1 ORDER BY kind`,
      [userId],
    )) as Array<{ kind: ChannelKind; address: string }>;
    return rows.map((r) => ({ kind: r.kind, address: r.address, maskedAddress: maskAddress(r.address) }));
  }

  /** UPSERT（唯一约束 `(user_id, kind)`）：同一渠道重复配置 = 换地址，不新增第二条 */
  async putPref(userId: number, kind: string, address: unknown): Promise<{ kind: ChannelKind; maskedAddress: string }> {
    const k = this.parseKind(kind);
    const value = typeof address === 'string' ? address.trim() : '';
    if (!value) throw new BadRequestException('缺少投递地址');
    if (value.length > MAX_ADDRESS) throw new BadRequestException('投递地址过长（上限 256 字符）');

    const rows = (await this.ds.query(
      `INSERT INTO user_notify_prefs (user_id, kind, address) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, kind) DO UPDATE SET address = EXCLUDED.address, updated_at = now()
       RETURNING kind, address`,
      [userId, k, value],
    )) as Array<{ kind: ChannelKind; address: string }>;
    return { kind: rows[0].kind, maskedAddress: maskAddress(rows[0].address) };
  }

  /** 幂等：删不存在的行也返回成功（控制器回 204），前端无需先查再删 */
  async removePref(userId: number, kind: string): Promise<void> {
    this.parseKind(kind);
    await this.ds.query(`DELETE FROM user_notify_prefs WHERE user_id=$1 AND kind=$2`, [userId, kind]);
  }

  /** 未知渠道 → 400（错误消息只提 kind，不回显其它任何值） */
  private parseKind(kind: string): ChannelKind {
    if (!(CHANNEL_KINDS as readonly string[]).includes(kind)) {
      throw new BadRequestException(`未知的通知渠道：${kind}`);
    }
    return kind as ChannelKind;
  }

  /** 项目不存在 → 404（否则外键失败会变成 500） */
  private async assertProject(projectId: number): Promise<void> {
    const rows = await this.ds.query(`SELECT id FROM projects WHERE id=$1`, [projectId]);
    if (!rows[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
  }
}
