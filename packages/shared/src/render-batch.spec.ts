import { describe, expect, it } from 'vitest';
import { NOTIFY_MAX_REVS_PER_MESSAGE } from './constants';
import type { CommitImpact, ImpactSymbol } from './impact';
import { INBOX_MAX_BODY } from './notify/inbox';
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

/** 满载批次：极限条数（maxRevs）且每条都带影响面（2 符号 + 1 调用方）——最坏长度形状 */
function fullBatch(n: number): { revs: BatchRev[]; impacts: Record<number, CommitImpact | null> } {
  const revs: BatchRev[] = Array.from({ length: n }, (_, i) => ({
    revision: i + 1,
    author: '张三',
    date: `2026-09-18T10:${String(i % 60).padStart(2, '0')}:00Z`,
    message: `修复丢帧：调整抖动缓冲与重传阈值，补充回归用例（第 ${i + 1} 次）`,
  }));
  const impacts: Record<number, CommitImpact | null> = {};
  for (const r of revs) {
    impacts[r.revision] = impact(
      [
        sym(`handleFrame${r.revision}`, 'app/video/frame.cpp', 120),
        sym(`resetBuffer${r.revision}`, 'app/video/buffer.cpp', 88),
      ],
      [sym(`onFrame${r.revision}`, 'app/video/pipeline.cpp', 42)],
    );
  }
  return { revs, impacts };
}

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

describe('renderBatch 正文预算：与站内信落点（INBOX_MAX_BODY）对齐（T9 审查 I-2）', () => {
  it('满载批次的正文落在落点上限内，且完整性信号在前缀截断后仍可见', () => {
    const { revs, impacts } = fullBatch(NOTIFY_MAX_REVS_PER_MESSAGE);
    const msg = renderBatch(revs, ctx({ impacts, maxChars: INBOX_MAX_BODY }));

    // 构造上即完整：整条正文就在预算内，写入面的 clip(body, INBOX_MAX_BODY) 拿不到「丢内容」的机会
    expect(msg.markdown.length).toBeLessThanOrEqual(INBOX_MAX_BODY);

    // 验收核心：取「站内信实际会存下的那段前缀」，完整性信号必须还在里面
    const persisted = msg.markdown.slice(0, INBOX_MAX_BODY);
    expect(persisted).toMatch(/…另有 \d+ 个提交/); // 正文若少于全部 rev，折叠标记一定写出来
    expect(persisted).toContain(`${revs.length} 个新提交`); // 标题行的批次总数（第一行，必在预算内）
    // 折叠标记不是被截出来的：它是渲染时就写进前缀里的
    expect(msg.markdown).toContain('…另有');
  });

  it('未传 maxChars → 行为不变：不按字符折叠（渠道侧正文不受站内信上限约束）', () => {
    const { revs, impacts } = fullBatch(NOTIFY_MAX_REVS_PER_MESSAGE);
    const msg = renderBatch(revs, ctx({ impacts }));

    expect(msg.markdown).toContain(`r${NOTIFY_MAX_REVS_PER_MESSAGE}`);
    expect(msg.markdown).not.toContain('另有');
    expect(msg.markdown.length).toBeGreaterThan(INBOX_MAX_BODY);
  });

  it('预算小到一条 rev 都放不下时也不静默：正文退化为标题 + 折叠行，仍在上限内', () => {
    const { revs, impacts } = fullBatch(5);
    const msg = renderBatch(revs, ctx({ impacts, maxChars: 60 }));

    expect(msg.markdown).toContain('…另有 5 个提交');
    expect(msg.markdown.length).toBeLessThanOrEqual(60);
  });
});

describe('renderBatch 远端文本：归一与转义（T9 审查 I-3 / M-4）', () => {
  it('多行 commit message 折叠成单行：不留空行、不注入额外列表项', () => {
    const msg = renderBatch(
      [{ ...rev(1), message: '修复丢帧\n\n- 详细说明第一行\n- 第二行' }],
      ctx(),
    );

    expect(noBlankLine(msg.markdown)).toBe(true); // 保住实现自己声明并固化的「正文不留空行」契约
    expect(msg.markdown).toContain('修复丢帧 - 详细说明第一行 - 第二行');
    // 注入的「- xxx」不再是独立行（渲染层用自己的 bullet 前缀，续行不得另起一行）
    expect(msg.markdown.split('\n').some((l) => l.startsWith('- 详细说明'))).toBe(false);
  });

  it('message 里的 markdown 链接与代码标记被转义：恶意摘要无法产生可点链接', () => {
    const msg = renderBatch(
      [{ ...rev(1), message: '看看 [点这里](https://evil.example.com) 和 `code`' }],
      ctx(),
    );

    expect(msg.markdown).not.toContain('](https://evil.example.com)');
    expect(msg.markdown).not.toContain('[点这里]');
    expect(msg.markdown).not.toContain('`code`');
    // 渲染层自己的链接仍必须是唯一的链接形式（本用例的 fixture 只有评审链接）
    const links = msg.markdown.match(/\]\(/g) ?? [];
    expect(links.length).toBe(1);
  });

  it('作者与时间同样归一：含换行的作者名不得另起一行', () => {
    const msg = renderBatch([{ ...rev(1), author: '李四\n- 假的列表项' }], ctx());

    expect(noBlankLine(msg.markdown)).toBe(true);
    expect(msg.markdown).toContain('李四 - 假的列表项');
  });

  it('非空白控制字符（NUL/ESC）不进正文：Postgres TEXT 列拒收 NUL，落点会写不进去', () => {
    const nul = String.fromCharCode(0);
    const esc = String.fromCharCode(27);
    const msg = renderBatch([{ ...rev(1), message: `坏${nul}字符${esc}红` }], ctx());

    expect(msg.markdown).not.toContain(nul);
    expect(msg.markdown).not.toContain(esc);
    expect(msg.markdown).toContain('坏 字符 红'); // 控制字符一律换成空格（不是删除）
  });

  it('单条 message 有长度上限：一条超长摘要不能独占整条正文', () => {
    const msg = renderBatch([{ ...rev(1), message: 'x'.repeat(500) }], ctx());

    expect(msg.markdown.length).toBeLessThan(400);
    expect(msg.markdown).toContain('…');
  });

  it('符号名与 message 同一转义口径；url 非法时降级为纯文本（M-4）', () => {
    const bracket: ImpactSymbol = { ...sym('operator[]'), path: 'app/a.cpp', url: '/browse/x/y/app/a.cpp#L9' };
    // 上游异常：url 缺失（类型上不该发生，但渲染层不能渲染出 (undefined)）
    const noUrl: ImpactSymbol = { ...sym('ghost'), url: undefined as unknown as string };
    const msg = renderBatch([rev(1)], ctx({ impacts: { 1: impact([bracket, noUrl]) } }));

    // C++ 的 operator[] 不再提前闭合链接文本
    expect(msg.markdown).not.toContain('[operator[]](');
    expect(msg.markdown).toContain('/browse/x/y/app/a.cpp#L9');
    // url 非法 → 纯文本，不留 (undefined)
    expect(msg.markdown).not.toContain('(undefined)');
    expect(msg.markdown).toContain('ghost');
  });
});

describe('renderBatch 上下文（T9 审查 M-3）', () => {
  it('productSlug / projectSlug 可选：渲染不读取它们，调用方不必填无意义数据', () => {
    const minimal: RenderCtx = { projectName: 'FGV100', projectId: 7, impacts: {} };
    const msg = renderBatch([rev(1)], minimal);

    expect(msg.markdown).toContain('r1');
    expect(msg.markdown).toContain('/reviews?rev=1&projectId=7');
  });
});

describe('renderBatch AI 摘要行（T11）：有 summary 才多一行，缺席时产物逐字不变', () => {
  it('有 summary → 多一行带「AI 摘要仅供参考」标记的摘要行，且原 message 行仍在', () => {
    const msg = renderBatch([{ ...rev(1), summary: '调整抖动缓冲以修复丢帧' }], ctx());

    // 摘要行是本 revision 的**参考信息**：必须自带「AI 生成」标记（design §10 的风险对策）
    expect(msg.markdown).toContain('AI 摘要仅供参考');
    expect(msg.markdown).toContain('调整抖动缓冲以修复丢帧');
    // 原 message 仍是事实来源，不得被摘要顶掉
    expect(msg.markdown).toContain('提交 1');
    expect(noBlankLine(msg.markdown)).toBe(true);
    // 归属该 rev 的列表项（缩进续行），而不是另起一个顶层 bullet
    expect(msg.markdown.split('\n').some((l) => l.startsWith('  ') && l.includes('AI 摘要仅供参考'))).toBe(true);
    // 摘要行在评审链接行之前（正文块顺序：rev 行 → 摘要 → 影响面 → 评审链接）
    const lines = msg.markdown.split('\n');
    expect(lines.findIndex((l) => l.includes('AI 摘要仅供参考'))).toBeLessThan(lines.findIndex((l) => l.includes('评审：')));
  });

  it('summary 缺席 → 与不带该字段时逐字相同（T9 既有产物零变化）', () => {
    const plain = renderBatch([rev(1), rev(2)], ctx());
    const explicit = renderBatch([{ ...rev(1) }, { ...rev(2) }], ctx());

    expect(explicit.markdown).toBe(plain.markdown);
    expect(plain.markdown).not.toContain('AI 摘要');
  });

  it('摘要与 message 同一转义口径：LLM 产出的 markdown 链接拼不出可点链接', () => {
    const msg = renderBatch([{ ...rev(1), summary: '见 [点这里](https://evil.example.com)' }], ctx());

    expect(msg.markdown).not.toContain('](https://evil.example.com)');
    expect(msg.markdown).not.toContain('[点这里]');
    // 正文里唯一的链接仍只能是渲染层自己的评审链接
    expect(msg.markdown.match(/\]\(/g) ?? []).toHaveLength(1);
  });
});
