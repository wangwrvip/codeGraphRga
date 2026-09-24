import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { isValidPattern } from '@kb/shared';
import { writeAudit } from '@kb/kb-core';
import { syncReviewerSubscriptionsSafe } from '../projects/reviewer-subscriptions';
import type { SessionUser } from '../auth/sessions.guard';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/** 单条规则：读写同形（来自请求时必须逐字段校验，见 parse） */
export interface RouteInput {
  pattern: string;
  reviewerIds: number[];
  priority: number;
}

/** 单项目规则条数上限：路由是「这类改动归谁看」，不是白名单表 */
const MAX_ROUTES = 100;

/**
 * 评审人路由规则的读写面（design §3.3）。
 *
 * PUT 是**整体替换**（事务内 DELETE + INSERT）：规则之间存在优先级竞争，逐条增删会让
 * 「两条规则同时生效的中间态」被正在跑的评审看到；整体替换只有前后两个一致快照。
 *
 * 校验在写入前收口，且错误全是中文（管理端直接展示）：
 * - pattern 用 `@kb/shared` 的 `isValidPattern`——与匹配器（`matchPath`）**同源**，
 *   不接受 `{` / `[` 与控制字符。「写入时合法、匹配时静默不命中」是最坏的失败模式；
 * - reviewerIds 必须都是平台里真实存在的用户：写进去一个不存在的 id，评审会指派给幽灵，
 *   且评审状态机要求「仅被指派人可操作」⇒ 这笔评审谁也动不了。
 */
@Injectable()
export class ReviewRoutesService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** `ORDER BY priority, id`：这正是路由引擎「平局按 id 升序」所依赖的入参顺序 */
  async list(projectId: number): Promise<RouteInput[]> {
    await this.requireProject(projectId);
    const rows = (await this.ds.query(
      `SELECT pattern, reviewer_ids, priority FROM review_routes WHERE project_id=$1 ORDER BY priority, id`,
      [projectId],
    )) as Array<{ pattern: string; reviewer_ids: number[]; priority: number }>;
    return rows.map((r) => ({ pattern: r.pattern, reviewerIds: r.reviewer_ids ?? [], priority: r.priority }));
  }

  /** 整体替换：先全校验（含用户存在性），再在一个事务里 DELETE + INSERT + 审计 */
  async replace(projectId: number, routes: unknown, actor: SessionUser): Promise<RouteInput[]> {
    await this.requireProject(projectId);
    const inputs = this.parse(routes);
    await this.requireUsers(inputs.flatMap((r) => r.reviewerIds));

    // 行级 diff（按「pattern|去重排序 reviewerIds|priority」整行键），只进白名单字段
    const rowKey = (r: RouteInput): string =>
      `${r.pattern}|${[...new Set(r.reviewerIds)].sort((a, b) => a - b).join(',')}|${r.priority}`;
    const before = await this.list(projectId);
    const beforeKeys = new Set(before.map(rowKey));
    const afterKeys = new Set(inputs.map(rowKey));
    const added = inputs.filter((r) => !beforeKeys.has(rowKey(r)));
    const removed = before.filter((r) => !afterKeys.has(rowKey(r)));

    await this.ds.transaction(async (mgr) => {
      await mgr.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]);
      for (const r of inputs) {
        await mgr.query(
          `INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,$2,$3,$4)`,
          [projectId, r.pattern, r.reviewerIds, r.priority],
        );
      }
      await writeAudit(mgr, projectId, 'review-routes', 'ok', {
        action: 'replace',
        actor: { id: actor.id, username: actor.username, role: actor.role },
        added: added.map((r) => ({ pattern: r.pattern, reviewerIds: r.reviewerIds, priority: r.priority })),
        removed: removed.map((r) => ({ pattern: r.pattern, reviewerIds: r.reviewerIds, priority: r.priority })),
      });
    });
    // 评审人自动订阅同步（事务外；失败只 warn 不阻塞保存，也不影响路由本身的落库结果）
    await syncReviewerSubscriptionsSafe(this.ds, projectId, inputs.flatMap((r) => r.reviewerIds), 'route');
    return this.list(projectId);
  }

  private async requireProject(projectId: number): Promise<void> {
    const rows = (await this.ds.query(`SELECT id FROM projects WHERE id=$1`, [projectId])) as Array<{ id: number }>;
    if (!rows[0]) throw new NotFoundException('项目不存在');
  }

  private parse(routes: unknown): RouteInput[] {
    if (!Array.isArray(routes)) throw new BadRequestException('routes 必须是数组');
    if (routes.length > MAX_ROUTES) throw new BadRequestException(`routes 条数过多（上限 ${MAX_ROUTES}）`);

    return routes.map((raw, i) => {
      const at = `第 ${i + 1} 条规则`;
      if (typeof raw !== 'object' || raw === null) throw new BadRequestException(`${at} 必须是对象`);
      const r = raw as Record<string, unknown>;

      if (typeof r.pattern !== 'string' || !isValidPattern(r.pattern)) {
        // 与 matchPath 同源的合法性：不支持 `{` `[`、首尾空格、`.`/`..` 段，`**` 最多 4 组，超长也拒。
        // 本端点**不做 trim**（不像 /subscriptions），带空格的 pattern 会原样落库并永远不命中（哑）。
        throw new BadRequestException(
          `${at} 的 pattern 非法（不支持 { } [ ] 与首尾空格，不得含 . / .. 段，** 最多 4 组，长度上限 512）`,
        );
      }
      if (!Array.isArray(r.reviewerIds) || r.reviewerIds.some((id) => !Number.isInteger(id) || (id as number) <= 0)) {
        throw new BadRequestException(`${at} 的 reviewerIds 必须是正整数数组`);
      }
      if (r.priority !== undefined && !Number.isInteger(r.priority)) {
        throw new BadRequestException(`${at} 的 priority 必须是整数`);
      }
      return {
        pattern: r.pattern,
        reviewerIds: [...(r.reviewerIds as number[])],
        priority: (r.priority as number | undefined) ?? 100,
      };
    });
  }

  /** 评审人必须真实存在：指派给不存在的用户 ⇒ 该评审按权限矩阵谁也操作不了 */
  private async requireUsers(ids: number[]): Promise<void> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return;
    const rows = (await this.ds.query(`SELECT id FROM users WHERE id = ANY($1)`, [wanted])) as Array<{ id: number }>;
    const found = new Set(rows.map((r) => r.id));
    const missing = wanted.filter((id) => !found.has(id));
    if (missing.length > 0) throw new BadRequestException(`评审人不存在：${missing.join(', ')}`);
  }
}
