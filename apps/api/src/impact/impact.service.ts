import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import type { CommitImpact } from '@kb/shared';

/**
 * 影响面查询：commits.impact jsonb 的只读出口（T6 落库、本服务读出）。
 *
 * 只回 jsonb 本身，不套外壳：评审页/通知渲染拿到的就是落库结构（design §2.3）。
 * 「项目不存在」由控制器先行校验（getProjectRow），本服务只负责 commits 行的存在性。
 */
@Injectable()
export class ImpactService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /**
   * 登录可读。三种形态：
   * - 已计算 → 原样返回落库的 jsonb（**不得**重排、补字段或改写降级标注）；
   * - `impact IS NULL`（尚未计算）→ 返回合成的 `unavailable`（**不 404**，评审页要能显示「尚未计算」）；
   * - commits 行不存在 → 404。
   */
  async getCommitImpact(projectId: number, rev: number): Promise<CommitImpact> {
    const rows = await this.ds.query(
      `SELECT impact FROM commits WHERE project_id = $1 AND revision = $2`,
      [projectId, rev],
    );
    if (!rows[0]) throw new NotFoundException('提交不存在');
    const impact = rows[0].impact as CommitImpact | null;
    return impact ?? notComputedImpact();
  }
}

/**
 * 「尚未计算」的占位影响面。
 *
 * ⚠️ 本对象是 **api 侧合成**的，**不是** `commits.impact` 的落库值（那一列此刻仍是 NULL，
 * 本接口是只读的、不写回）。合成的两处：
 * - `reason: '尚未计算'` —— 与「已计算但整份算不出来」（T6 落库的 `level:'unavailable'` +
 *   真实失败原因，如索引缺失 / svn diff 失败 / 凭据解密失败）**文案不同**，前端据此区分两种降级；
 * - `computed_at: ''` —— 空串表示「没有计算时间」这一 NULL 语义，**不是**一个真实时间戳。
 *   取空串而非 `null`：`CommitImpact.computed_at` 声明为 `string`（非可选），改类型要动 T6 的
 *   公共契约；空串在 `new Date('')` 下得到 Invalid Date，不会被误读成有效时间。
 *
 * 将来若有人拿 `/impact` 的响应反推落库结构，务必注意这两处差异。
 */
function notComputedImpact(): CommitImpact {
  return { level: 'unavailable', computed_at: '', reason: '尚未计算', files: [] };
}
