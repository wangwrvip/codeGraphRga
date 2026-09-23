import { TRUNCATION_MARK, canAccess, flattenDiff, queryAsOf, queryCommitsPage, resolveProject, SvnUnreachableError, svnDiffParsed } from '@kb/kb-core';
import { clampLimit, projectNotFoundOutput, toViewer, type ToolContext, type ToolDeps, type ToolOutput } from './types';

/** kb_svn_history 入参：action=log（limit/q）或 action=diff（rev 单提交 / from+to 区间） */
export interface KbSvnHistoryInput {
  project: string | number;
  action: 'log' | 'diff';
  limit?: number;
  from?: number;
  to?: number;
  rev?: number;
  q?: string;
}

/**
 * kb_svn_history：提交历史与差异（只读）。
 * - log：直读 commits 缓存表（queryCommitsPage），附 asOf 提示数据可能滞后；
 *   **不做** api HistoryService 的滞后补入队——MCP 零写副作用（唯一例外是 kind='mcp' 审计）。
 * - diff：rev 有值 → rev-1:rev，否则 from:to；svnDiffParsed 走 svn URL（绝不开工作副本写面）；
 *   文本超 KB_MCP_DIFF_MAX_CHARS 截断并标注（flattenDiff 的预算纪律）。
 * svn 不可达 → isError + 固定中文文案（SvnUnreachableError 不携带内层 stderr，杜绝凭据外泄）。
 */
export async function kbSvnHistory(deps: ToolDeps, ctx: ToolContext, input: KbSvnHistoryInput): Promise<ToolOutput> {
  const viewer = toViewer(ctx);
  const row = await resolveProject(deps.ds, input.project);
  // group-project-access：未授权与不存在同文本、可用清单同过滤（design §2.4）；admin 在 canAccess 内短路
  if (!row) return projectNotFoundOutput(deps, input.project, viewer);
  if (!(await canAccess(deps.ds, viewer, row.id))) return projectNotFoundOutput(deps, input.project, viewer);
  const project = `${row.product_slug}/${row.slug}`;

  if (input.action === 'log') {
    const limit = clampLimit(input.limit, 20, 100);
    const { total, items } = await queryCommitsPage(deps.ds, row.id, { q: input.q?.trim() || undefined, page: 1, pageSize: limit });
    const asOf = await queryAsOf(deps.ds, row.id);
    const lines = items.map(
      (r) => `- r${r.revision} ${r.author} ${r.commitDate} ${r.message.replace(/\s+/g, ' ').slice(0, 120)}（${r.changedCount} 个文件）`,
    );
    const text = [
      `项目 ${project} 共 ${total} 条提交（本次显示 ${items.length} 条）：`,
      ...lines,
      `asOf ${asOf ?? '未知'}：commits 为同步缓存，可能滞后于 svn HEAD（本工具不做滞后补同步）。`,
    ].join('\n');
    return { text, structuredContent: { projectId: row.id, project, total, asOf, items } };
  }

  // —— diff ——
  const { rev, from, to } = input;
  if (rev !== undefined && (!Number.isInteger(rev) || rev < 1)) {
    return { isError: true, text: 'rev 必须是正整数。', structuredContent: { projectId: row.id, project } };
  }
  if (rev === undefined && (from === undefined || to === undefined)) {
    return { isError: true, text: 'diff 需要 rev（单提交 r-1:r）或 from 与 to（区间 from:to）。', structuredContent: { projectId: row.id, project } };
  }
  if (rev === undefined && (!Number.isInteger(from) || !Number.isInteger(to) || (from as number) < 0 || (to as number) < 0)) {
    return { isError: true, text: 'from/to 必须是非负整数。', structuredContent: { projectId: row.id, project } };
  }
  if (rev === undefined && (from as number) >= (to as number)) {
    return { isError: true, text: 'from 必须小于 to。', structuredContent: { projectId: row.id, project } };
  }
  const rangeFrom = rev !== undefined ? rev - 1 : (from as number);
  const rangeTo = rev !== undefined ? rev : (to as number);

  let files;
  try {
    files = await svnDiffParsed({ svn: deps.svn, cfg: deps.cfg }, row, rangeFrom, rangeTo);
  } catch (e) {
    if (e instanceof SvnUnreachableError) {
      return {
        isError: true,
        text: `svn 不可达，无法获取 r${rangeFrom}:r${rangeTo} 的差异。请稍后重试或检查 svn 服务可用性。`,
        structuredContent: { projectId: row.id, project, from: rangeFrom, to: rangeTo },
      };
    }
    throw e;
  }
  // 预算内摊平（TRUNCATION_MARK 结尾 = 装不下的整行/hunk 被丢）；结构化面只给摘要，文本本体走 content
  const text = flattenDiff(files, deps.cfg.mcp.diffMaxChars);
  const truncated = text.includes(TRUNCATION_MARK);
  return {
    text,
    structuredContent: {
      projectId: row.id, project, from: rangeFrom, to: rangeTo,
      files: files.length, truncated, diffChars: text.length,
    },
  };
}
