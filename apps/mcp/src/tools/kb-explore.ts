import { join } from 'node:path';
import {
  canAccess,
  FtsUnavailableError,
  IndexNotReadyError,
  Retrieval,
  assertIndexReady,
  resolveProject,
  toHitDto,
  workdirOf,
  type HitDtoLike,
} from '@kb/kb-core';
import { absoluteUrl, clampLimit, projectNotFoundOutput, toViewer, type ToolContext, type ToolDeps, type ToolOutput } from './types';

/** kb_explore 入参（契约见 change 设计 §6.3）：symbol/full 走检索面，refs/impact 走 callers/callees/impact */
export interface KbExploreInput {
  project: string | number;
  mode: 'symbol' | 'full' | 'refs' | 'impact';
  query?: string;
  symbol?: string;
  limit?: number;
}

/**
 * 检索信号量池（设计 §3 三池语义）：MCP 进程是 api SearchService 池 / QA 面池之外的第三池。
 * Retrieval 实例进程级共享（deps.cg 在一个进程内恒为同一实例），保证本进程对同一项目的
 * codegraph CLI 并发 ≤ maxPerProject，而不是每次调用各开一个无限制的池。
 */
let sharedRetrieval: Retrieval | null = null;
function retrievalOf(deps: ToolDeps): Retrieval {
  if (!sharedRetrieval) sharedRetrieval = new Retrieval(deps.cg);
  return sharedRetrieval;
}

/** 行级命中（name/kind/path/line）——symbol/callers/callees/impact/full 五路的公共投影 */
type RawHit = { name: string; kind: string; path: string; line: number };

/**
 * kb_explore：代码知识库只读检索。
 * 错误一律转 isError + 中文文本（不崩进程、不 5xx）：
 * 项目不存在 → 附可用清单；索引未就绪 → 提示 index_status；索引库不可读 → 提示索引缺失。
 */
export async function kbExplore(deps: ToolDeps, ctx: ToolContext, input: KbExploreInput): Promise<ToolOutput> {
  const viewer = toViewer(ctx);
  const row = await resolveProject(deps.ds, input.project);
  if (!row) return projectNotFoundOutput(deps, input.project, viewer);
  // group-project-access：未授权与不存在同文本（design §2.4）；admin 在 canAccess 内短路
  if (!(await canAccess(deps.ds, viewer, row.id))) return projectNotFoundOutput(deps, input.project, viewer);

  try {
    assertIndexReady(row);
  } catch (e) {
    if (e instanceof IndexNotReadyError) {
      return {
        isError: true,
        text: `项目索引未就绪（index_status=${row.index_status}），请等索引完成后重试。`,
        structuredContent: { projectId: row.id, project: `${row.product_slug}/${row.slug}`, indexStatus: row.index_status },
      };
    }
    throw e;
  }

  const mode = input.mode;
  const query = input.query?.trim() ?? '';
  const symbol = input.symbol?.trim() ?? '';
  if ((mode === 'symbol' || mode === 'full') && !query) {
    return { isError: true, text: `mode=${mode} 时 query 必填且非空。`, structuredContent: { projectId: row.id, mode } };
  }
  if ((mode === 'refs' || mode === 'impact') && !symbol) {
    return { isError: true, text: `mode=${mode} 时 symbol 必填。`, structuredContent: { projectId: row.id, mode } };
  }

  const limit = clampLimit(input.limit, 20, 50);
  const workdir = workdirOf(row);
  const retrieval = retrievalOf(deps);
  let rawHits: RawHit[];
  try {
    switch (mode) {
      case 'symbol':
        rawHits = await retrieval.symbolSearch(row.id, workdir, query, limit);
        break;
      case 'full':
        // mode=full：FTS5 只读直读项目自己的索引库；库缺失/不可读 → 与「未就绪」同级的提示，不崩进程
        try {
          rawHits = await retrieval.fullTextSearch(row.id, join(workdir, '.codegraph', 'codegraph.db'), query, limit);
        } catch (e) {
          if (e instanceof FtsUnavailableError) {
            return {
              isError: true,
              text: '项目索引不存在或不可读（缺少可用的 .codegraph 索引库），请先完成索引。',
              structuredContent: { projectId: row.id, mode },
            };
          }
          throw e;
        }
        break;
      case 'refs': {
        const [callers, callees] = await Promise.all([
          retrieval.callers(row.id, workdir, symbol, limit),
          retrieval.callees(row.id, workdir, symbol, limit),
        ]);
        rawHits = [...callers, ...callees].slice(0, limit);
        break;
      }
      case 'impact':
        rawHits = await retrieval.impact(row.id, workdir, symbol);
        break;
    }
  } catch (e) {
    return {
      isError: true,
      text: `检索失败：${e instanceof Error ? e.message : String(e)}`,
      structuredContent: { projectId: row.id, mode },
    };
  }

  const project = `${row.product_slug}/${row.slug}`;
  const hits: Array<HitDtoLike & { absoluteUrl?: string }> = rawHits.map((h) => {
    const dto = toHitDto({ productSlug: row.product_slug, projectSlug: row.slug }, h.name, h.kind, h.path, h.line);
    // webBaseUrl 未配置时只有相对 url（与通知链接同口径），配置了才补 absoluteUrl
    if (deps.cfg.webBaseUrl) return { ...dto, absoluteUrl: absoluteUrl(deps.cfg, dto.url) };
    return dto;
  });
  const text = [
    `项目 ${project} 检索（mode=${mode}）命中 ${hits.length} 条：`,
    ...hits.map((h) => `- ${h.name}（${h.kind}）${h.path}:${h.line} → ${h.absoluteUrl ?? h.url}`),
  ].join('\n');
  return { text, structuredContent: { projectId: row.id, project, mode, count: hits.length, hits } };
}
