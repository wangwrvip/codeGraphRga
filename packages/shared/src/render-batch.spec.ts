import { describe, expect, it } from 'vitest';
import { NOTIFY_MAX_REVS_PER_MESSAGE } from './constants';
import type { CommitImpact, ImpactSymbol } from './impact';
import { renderBatch, type BatchRev, type RenderCtx } from './render-batch';

const BASE = 'https://kb.example.com';

const sym = (name: string, path = 'app/a.c', line = 1): ImpactSymbol => ({
  name,
  path,
  line,
  kind: 'function',
  url: `/browse/surveillance/fgv100/${path}#L${line}`,
});

const impact = (symbols: ImpactSymbol[], callers: ImpactSymbol[] = []): CommitImpact => ({
  level: 'symbol',
  computed_at: '2026-09-18T10:05:00Z',
  files: [{ path: 'app/a.c', level: 'symbol', symbols, callers }],
});

const rev = (revision: number): BatchRev => ({
  revision,
  author: '张三',
  date: `2026-09-18T10:${String(revision % 60).padStart(2, '0')}:00Z`,
  message: `提交 ${revision}`,
});

function ctx(over: Partial<RenderCtx> = {}): RenderCtx {
  return {
    projectName: 'FGV100',
    productSlug: 'surveillance',
    projectSlug: 'fgv100',
    projectId: 7,
    impacts: {},
    webBaseUrl: BASE,
    ...over,
  };
}

/** 「不留空行」的统一判定：正文任何一行都不是空白行 */
const noBlankLine = (markdown: string): boolean => markdown.split('\n').every((l) => l.trim() !== '');

describe('renderBatch：同批 revisions → 一条 markdown', () => {
  it('5 个 revision 渲染成一条：标题含项目名与 rev 数，正文含每个 rev 的 rev/作者/时间/摘要', () => {
    const revs = [1, 2, 3, 4, 5].map(rev);
    const msg = renderBatch(revs, ctx());

    expect(msg.title).toContain('FGV100');
    expect(msg.title).toContain('5 个新提交');
    for (const r of revs) {
      expect(msg.markdown).toContain(`r${r.revision}`);
      expect(msg.markdown).toContain(r.author);
      expect(msg.markdown).toContain(r.date);
      expect(msg.markdown).toContain(r.message);
    }
    expect(noBlankLine(msg.markdown)).toBe(true);
  });

  it('影响面摘要：复用符号自带 url，最多 3 个符号 + 3 个调用方，超出以「…」收口', () => {
    const symbols = [sym('s1'), sym('s2'), sym('s3'), sym('s4')];
    const callers = [sym('c1', 'app/c.c'), sym('c2', 'app/c.c'), sym('c3', 'app/c.c'), sym('c4', 'app/c.c')];
    const msg = renderBatch([rev(1)], ctx({ impacts: { 1: impact(symbols, callers) } }));

    expect(msg.markdown).toContain('s1');
    expect(msg.markdown).toContain('s3');
    expect(msg.markdown).not.toContain('s4'); // 超出第 3 个不再列出
    expect(msg.markdown).toContain('c3');
    expect(msg.markdown).not.toContain('c4');
    expect(msg.markdown).toContain('主要调用方');
    expect(msg.markdown).toContain('…');
    // 链接直接用 CommitImpact.symbol.url，不二次拼接
    expect(msg.markdown).toContain('/browse/surveillance/fgv100/app/a.c#L1');
    expect(msg.markdown).toContain('/browse/surveillance/fgv100/app/c.c#L1');
  });

  it('impact 为 null 或 level=unavailable → 省略影响面段落（不留空行、不写「不可用」）', () => {
    const msg = renderBatch([rev(1), rev(2)], ctx({
      impacts: {
        1: null,
        2: { level: 'unavailable', computed_at: '2026-09-18T10:05:00Z', reason: 'codegraph 超时', files: [] },
      },
    }));

    expect(msg.markdown).not.toContain('影响面');
    expect(msg.markdown).not.toContain('不可用');
    expect(noBlankLine(msg.markdown)).toBe(true);
  });

  it('impact 存在但既无符号也无调用方（文件级降级）→ 同样省略影响面段落', () => {
    const msg = renderBatch([rev(1)], ctx({
      impacts: {
        1: { level: 'file', computed_at: 'x', reason: '未命中符号', files: [{ path: 'app/a.c', level: 'file', symbols: [], callers: [] }] },
      },
    }));

    expect(msg.markdown).not.toContain('影响面');
    expect(noBlankLine(msg.markdown)).toBe(true);
  });

  it('评审链接：每个 revision 一条含 rev 与 projectId；webBaseUrl 未配/为空串 → 相对链接', () => {
    const msg = renderBatch([rev(11), rev(12)], ctx());
    expect(msg.markdown).toContain(`${BASE}/reviews?rev=11&projectId=7`);
    expect(msg.markdown).toContain(`${BASE}/reviews?rev=12&projectId=7`);
    expect(msg.url).toBe(`${BASE}/reviews?projectId=7`);

    const rel = renderBatch([rev(11)], ctx({ webBaseUrl: undefined }));
    expect(rel.markdown).toContain('(/reviews?rev=11&projectId=7)');
    expect(rel.markdown).not.toContain(BASE);
    expect(rel.url).toBe('/reviews?projectId=7');

    // 容器里 `KB_WEB_BASE_URL=${VAR:-}` 会把未配置渲染成空串——按真值兜底，等同未配置
    expect(renderBatch([rev(11)], ctx({ webBaseUrl: '' })).markdown).toContain('(/reviews?rev=11&projectId=7)');

    // 末尾斜杠不产生双斜杠
    expect(renderBatch([rev(11)], ctx({ webBaseUrl: `${BASE}/` })).markdown)
      .toContain(`(${BASE}/reviews?rev=11&projectId=7)`);
  });

  it('折叠上限：只列前 N 条 + 一行「…另有 M 个提交」，标题给批次总数', () => {
    const revs = Array.from({ length: 25 }, (_, i) => rev(i + 1));

    const msg = renderBatch(revs, ctx({ maxRevs: 20 }));
    expect(msg.markdown).toContain('r20');
    expect(msg.markdown).not.toContain('r21');
    expect(msg.markdown).toContain('…另有 5 个提交');
    expect(msg.title).toContain('25 个新提交'); // 标题是批次总数，不是折叠后的条数

    // maxRevs 缺省 → NOTIFY_MAX_REVS_PER_MESSAGE
    expect(NOTIFY_MAX_REVS_PER_MESSAGE).toBe(20);
    expect(renderBatch(revs, ctx()).markdown).toContain('…另有 5 个提交');

    // 0 是 falsy（真值兜底）→ 取默认值而不是「一条都不列」
    expect(renderBatch(revs, ctx({ maxRevs: 0 })).markdown).toContain('…另有 5 个提交');

    // 恰等于上限 → 不折叠
    expect(renderBatch(revs.slice(0, 20), ctx({ maxRevs: 20 })).markdown).not.toContain('另有');
  });

  it('level 固定 info；纯函数：同一输入两次调用输出一致且不改动入参', () => {
    const revs = [rev(1), rev(2)];
    const c = ctx({ impacts: { 1: impact([sym('s1')]) } });
    const snapshot = JSON.stringify(c);

    const a = renderBatch(revs, c);
    const b = renderBatch(revs, c);

    expect(a.level).toBe('info');
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(c)).toBe(snapshot); // 入参零副作用
  });

  it('空批次不抛错：标题为 0，正文不含 rev 行与「另有」', () => {
    const msg = renderBatch([], ctx());
    expect(msg.title).toContain('0 个新提交');
    expect(msg.markdown).not.toContain('另有');
    expect(noBlankLine(msg.markdown)).toBe(true);
  });
});
