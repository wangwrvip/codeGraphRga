import { describe, expect, it } from 'vitest';
import type { AiBatchSummary } from '@kb/shared';
import type { CommitImpact, DiffFileDto, ReviewComment, ReviewFileDiffDto, ReviewFileItem } from '../api';
import {
  adoptedCommentBody,
  adoptedCommentPrefix,
  aiBatchNotice,
  aiCommentSeverity,
  aiSeveritySummary,
  anchorKey,
  buildAdoptedCommentBody,
  buildFileTree,
  buildReviewsQuery,
  canEditComment,
  canVoteReview,
  collectDirPaths,
  commentsByAnchor,
  diffFilesToItems,
  fileDiffErrorText,
  fileDiffState,
  fileRowBadges,
  filesSummary,
  filterFiles,
  flattenFileTree,
  impactSectionState,
  isAiCommentAdopted,
  noContentReason,
  pageCount,
  parseAdoptedCommentBody,
  parseAnchorInput,
  splitComments,
  statusLabel,
  verdictProgress,
  visibleAiComments,
  voteAvailability,
} from './review-view-model';

const comment = (over: Partial<ReviewComment>): ReviewComment => ({
  id: 1, path: null, line: null, body: 'x', authorId: 1, authorName: 'u',
  source: 'human', engine: null, createdAt: '2026-09-18T00:00:00.000Z', ...over,
});

describe('评审页派生逻辑', () => {
  /**
   * 逐人表态（multi-reviewer-consensus）：1.2 后 transition 只收 approved/rejected，
   * 「开始评审」废止——按钮显隐不再看角色，只看「我在不在指派名单」（服务端对非指派
   * 一律 403，admin 也不例外）；展示层只是不给出一个必然失败的按钮。
   */
  describe('canVoteReview', () => {
    it('在名单内且已登录 → true；未登录/不在名单 → false（无角色参数）', () => {
      expect(canVoteReview([7, 8], 7)).toBe(true);
      expect(canVoteReview([7, 8], null)).toBe(false);
      expect(canVoteReview([7, 8], 99)).toBe(false);
      expect(canVoteReview([], 7)).toBe(false);
    });
  });

  describe('verdictProgress', () => {
    const input = {
      assigneeIds: [7, 8, 9],
      assignees: [{ id: 7, username: 'ra' }, { id: 8, username: 'rb' }],
      verdicts: [{ userId: 7, username: 'ra', verdict: 'approved' as const }],
    };
    it('merge 表态与名单，未表态者 fallback 名单名再 fallback #id', () => {
      const p = verdictProgress(input);
      expect(p.total).toBe(3);
      expect(p.approved).toBe(1);
      expect(p.rows).toEqual([
        { userId: 7, username: 'ra', verdict: 'approved' },
        { userId: 8, username: 'rb', verdict: 'none' },
        { userId: 9, username: '#9', verdict: 'none' },
      ]);
    });
    it('空表态 → 全 none，X/Y 为 0/3', () => {
      const p = verdictProgress({ ...input, verdicts: [] });
      expect(p).toMatchObject({ total: 3, approved: 0 });
      expect(p.rows.every((r) => r.verdict === 'none')).toBe(true);
    });
  });

  describe('voteAvailability', () => {
    it('终态 → 不可投「评审已定稿」', () => {
      expect(voteAvailability({ status: 'approved', isAssignee: true, myVerdict: null }))
        .toEqual({ canVote: false, reason: '评审已定稿' });
    });
    it('非指派 → 不可投「你不是这笔评审的评审人」', () => {
      expect(voteAvailability({ status: 'reviewing', isAssignee: false, myVerdict: null }))
        .toEqual({ canVote: false, reason: '你不是这笔评审的评审人' });
    });
    it('已表态 → 不可投「已表态过」', () => {
      expect(voteAvailability({ status: 'reviewing', isAssignee: true, myVerdict: 'rejected' }))
        .toEqual({ canVote: false, reason: '已表态过' });
    });
    it('非终态 + 指派 + 未表态 → 可投', () => {
      expect(voteAvailability({ status: 'pending', isAssignee: true, myVerdict: null }))
        .toEqual({ canVote: true, reason: '' });
    });
  });

  describe('评论分组', () => {
    it('AI 一组的 source 全是 ai，人工一组不含 ai；两组并集等于原列表、顺序保持不变', () => {
      const list = [
        comment({ id: 1, source: 'human' }),
        comment({ id: 2, source: 'ai', authorId: null, authorName: null, engine: 'llm-rag' }),
        comment({ id: 3, source: 'human' }),
      ];
      const { ai, human } = splitComments(list);
      expect(ai.map((c) => c.id)).toEqual([2]);
      expect(human.map((c) => c.id)).toEqual([1, 3]);
      expect([...ai, ...human].length).toBe(list.length);
    });

    it('没有 AI 评论时 AI 组为空数组（不抛错、不返回 undefined）', () => {
      expect(splitComments([comment({ id: 1 })]).ai).toEqual([]);
      expect(splitComments([]).human).toEqual([]);
    });
  });

  /**
   * N-6：保留的手动行级评论表单。
   *
   * 行级评论主入口是 diff 行尾「＋」；二进制文件、无 diff 内容或存量评审没有可点的
   * 行内入口，仍需要「文件 + 行号」手输定位。把两个输入变成 `{path, line}` 是纯逻辑，
   * 放在这里可测。
   */
  describe('行级锚点的表单输入（N-6）', () => {
    it('文件路径去掉首尾空格 + 行号为正整数 → 得到锚点', () => {
      expect(parseAnchorInput({ path: 'app/video/a.c', line: 12 })).toEqual({ path: 'app/video/a.c', line: 12 });
      expect(parseAnchorInput({ path: '  app/a.c  ', line: 1 })).toEqual({ path: 'app/a.c', line: 1 });
      // el-input-number 未填时给 null；清空后也可能回空串，两者都必须按「没填」处理
      expect(parseAnchorInput({ path: 'app/a.c', line: '7' })).toEqual({ path: 'app/a.c', line: 7 });
      expect(parseAnchorInput({ path: 'app/a.c', line: ' 7 ' })).toEqual({ path: 'app/a.c', line: 7 });
    });

    it('缺文件或缺行号 → null（绝不能提交一个半截锚点：服务端只按是否给齐来区分「行级」与「整体」）', () => {
      expect(parseAnchorInput({ path: '', line: 3 })).toBeNull();
      expect(parseAnchorInput({ path: '   ', line: 3 })).toBeNull();
      expect(parseAnchorInput({ path: 'app/a.c', line: null })).toBeNull();
      expect(parseAnchorInput({ path: 'app/a.c', line: undefined })).toBeNull();
      expect(parseAnchorInput({ path: 'app/a.c', line: '' })).toBeNull();
    });

    it('行号必须是正整数：0 / 负数 / 小数 / 非数字一律 null（#L0 是不存在的行，落库等于给出一条点不开的评论）', () => {
      for (const line of [0, -1, 1.5, 'abc', Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(parseAnchorInput({ path: 'app/a.c', line }), `line=${String(line)} 应被拒`).toBeNull();
      }
    });
  });

  describe('列表查询串', () => {
    it('全部过滤条件给齐时逐项落到查询串上', () => {
      expect(buildReviewsQuery({ projectId: 5, status: 'pending', mine: true, page: 2, pageSize: 20 }))
        .toEqual({ page: 2, pageSize: 20, projectId: 5, status: 'pending', mine: true });
    });

    it('mine 关掉时不发该参数（服务端的语义是「drained 到 mine=true」，发 false 只是噪音）', () => {
      expect(buildReviewsQuery({ mine: false, page: 1, pageSize: 20 })).toEqual({ page: 1, pageSize: 20 });
    });

    it('空 projectId / 空 status 不发：空串会被服务端当成一个真实的状态值', () => {
      expect(buildReviewsQuery({ projectId: null, status: '', mine: false, page: 1, pageSize: 20 }))
        .toEqual({ page: 1, pageSize: 20 });
    });
  });

  describe('两种降级语义不同构', () => {
    const unavailable: CommitImpact = { level: 'unavailable', computed_at: '', reason: '尚未计算', files: [] };

    it('影响面：请求未回来是 loading', () => {
      expect(impactSectionState({ loading: true, impact: null })).toBe('loading');
      expect(impactSectionState({ loading: true, impact: unavailable })).toBe('loading');
    });

    it('影响面：impact 为 null（未计算）→ unavailable，而不是错误态', () => {
      expect(impactSectionState({ loading: false, impact: null })).toBe('unavailable');
    });

    it('影响面：后端合成的 level=unavailable（那一次是 200）也算拿到了数据 → ready 交给 ImpactPanel 自己显示降级提示', () => {
      // 关键区别：这是**成功的响应**，不该在详情页再套一层「影响面不可用」的错误提示，
      // 否则「没算」（200 + 合成对象）与「算不出来」会在页面上显示成同一句话。
      expect(impactSectionState({ loading: false, impact: unavailable })).toBe('ready');
    });

    // diff 段的降级语义没有消失，只是随评审页换装搬进了「变更文件面板」一节：
    // svn 不可达的 503 → error 态 + 专属文案，与影响面的 200 互不遮蔽（见下）。
  });

  it('分页：总数与页大小算页数，空列表也至少 1 页', () => {
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(51, 50)).toBe(2);
    expect(pageCount(100, 50)).toBe(2);
    expect(pageCount(5, 0)).toBe(1);   // 页大小为 0 是非法输入，不返回 Infinity/NaN
  });

  it('状态中文名：认识的四态有中文，不认识的原样显示（不装作认识）', () => {
    expect(statusLabel('pending')).toBe('待评审');
    expect(statusLabel('approved')).toBe('已通过');
    expect(statusLabel('某个将来的状态')).toBe('某个将来的状态');
  });

  /**
   * 评审变更文件面板（文件清单 + 按需单文件 diff）。原始需求：变更文件可点击，点击后
   * 左右分栏显示新旧文件并带行号。这里测的是面板里**可离线判定**的那部分逻辑；
   * 点击取数与 DiffViewer 挂载由 review-detail-wiring.spec 的源码断言把守。
   */
  describe('变更文件面板', () => {
    const item = (over: Partial<ReviewFileItem> = {}): ReviewFileItem => ({
      path: 'a.c', additions: 1, deletions: 2,
      isBinary: false, isTruncated: false, skipped: false, stored: true, ...over,
    });
    const diff = (over: Partial<ReviewFileDiffDto> = {}): ReviewFileDiffDto => ({
      path: 'a.c', additions: 1, deletions: 2, hunks: [],
      isBinary: false, isTruncated: false, skipped: false, ...over,
    });
    const HUNK = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [] };

    /** 树形断言用紧凑投影：目录只看名与子树、文件只看名（file 引用单测在 flatten 里验） */
    const shape = (nodes: ReturnType<typeof buildFileTree>): unknown =>
      nodes.map((n) => (n.kind === 'dir' ? { d: n.name, ch: shape(n.children) } : { f: n.name }));

    it('buildFileTree：按路径段建嵌套树；同层目录在前、文件在后，各自按名升序（GitHub 文件树同款）', () => {
      const files = [
        item({ path: 'b/y.c' }),
        item({ path: 'a.c' }),
        item({ path: 'a/x.c' }),
        item({ path: 'a/m/n.c' }),
      ];
      expect(shape(buildFileTree(files))).toEqual([
        { d: 'a', ch: [{ d: 'm', ch: [{ f: 'n.c' }] }, { f: 'x.c' }] },
        { d: 'b', ch: [{ f: 'y.c' }] },
        { f: 'a.c' }, // 根下文件排在（排序后的）目录之后
      ]);
    });

    it('buildFileTree 是稀疏树：只喂命中子集时，未命中的目录整棵不出现、命中文件的祖先自动补全', () => {
      const tree = buildFileTree([item({ path: 'a/m/n.c' }), item({ path: 'c/z.c' })]);
      expect(shape(tree)).toEqual([
        { d: 'a', ch: [{ d: 'm', ch: [{ f: 'n.c' }] }] },
        { d: 'c', ch: [{ f: 'z.c' }] },
      ]);
    });

    it('buildFileTree：不同父目录下的同名目录互不干扰（按完整路径索引）；空清单给空树', () => {
      const tree = buildFileTree([item({ path: 'app/lib/a.c' }), item({ path: 'web/lib/b.c' })]);
      expect(shape(tree)).toEqual([
        { d: 'app', ch: [{ d: 'lib', ch: [{ f: 'a.c' }] }] },
        { d: 'web', ch: [{ d: 'lib', ch: [{ f: 'b.c' }] }] },
      ]);
      expect(buildFileTree([])).toEqual([]);
    });

    it('flattenFileTree：目录行带展开态、文件行带 file 引用；收起的子树整枝不产生行', () => {
      const n = item({ path: 'a/x.c' });
      const rootFile = item({ path: 'root.c' });
      const tree = buildFileTree([item({ path: 'a/m/n.c' }), n, item({ path: 'a/z.c' }), rootFile]);
      // 全收起：只见根层
      expect(flattenFileTree(tree, new Set())).toEqual([
        { kind: 'dir', name: 'a', path: 'a', depth: 0, expanded: false },
        { kind: 'file', name: 'root.c', path: 'root.c', depth: 0, file: rootFile },
      ]);
      // 展开 a：a 的孩子可见；a/m 仍收起（集合里没有 'a/m'）
      const rows = flattenFileTree(tree, new Set(['a']));
      expect(rows.map((r) => [r.kind, r.depth, r.path])).toEqual([
        ['dir', 0, 'a'],
        ['dir', 1, 'a/m'],
        ['file', 1, 'a/x.c'],
        ['file', 1, 'a/z.c'],
        ['file', 0, 'root.c'],
      ]);
      // 文件行携带清单项本体（模板的 +N/−N、徽标、点击取数都从它来）
      const xRow = rows.find((r) => r.path === 'a/x.c');
      expect(xRow && xRow.kind === 'file' && xRow.file).toBe(n);
    });

    it('collectDirPaths：深度优先列出全部目录路径（默认全展开 / 过滤强制展开都靠它）', () => {
      const tree = buildFileTree([item({ path: 'a/m/n.c' }), item({ path: 'a/x.c' }), item({ path: 'root.c' })]);
      expect(collectDirPaths(tree)).toEqual(['a', 'a/m']);
      expect(collectDirPaths([])).toEqual([]);
    });

    it('filterFiles：子串、大小写不敏感；空白查询回全量；保持清单序', () => {
      const files = [item({ path: 'libStore/StorePicMgr.c' }), item({ path: 'app/video/v.c' }), item({ path: 'README' })];
      expect(filterFiles(files, 'store')).toEqual([files[0]]);       // 目录名收敛（大小写不敏感）
      expect(filterFiles(files, '  V.C ')).toEqual([files[1]]);     // 首尾空格无所谓
      expect(filterFiles(files, '')).toEqual(files);                 // 全量
      expect(filterFiles(files, 'zzz')).toEqual([]);                // 无匹配给空数组（模板显示「没有匹配」）
    });

    it('fileRowBadges：四种「不完整」各有徽标，正常行一个都没有', () => {
      expect(fileRowBadges(item())).toEqual([]);
      expect(fileRowBadges(item({ isBinary: true }))).toEqual(['二进制']);
      expect(fileRowBadges(item({ isTruncated: true }))).toEqual(['超限截断']);
      expect(fileRowBadges(item({ skipped: true }))).toEqual(['差异未存']);
      expect(fileRowBadges(item({ stored: false }))).toEqual(['无文本差异']);
      expect(fileRowBadges(item({ isBinary: true, skipped: true }))).toEqual(['二进制', '差异未存']);
    });

    it('filesSummary：文件数与全量 ±N 求和；stored=false 行计数为 0 不影响总和', () => {
      const s = filesSummary([
        item({ additions: 10, deletions: 3 }),
        item({ additions: 5, deletions: 7 }),
        item({ stored: false, additions: 0, deletions: 0 }),
      ]);
      expect(s).toEqual({ count: 3, additions: 15, deletions: 10 });
    });

    describe('单文件状态机 fileDiffState', () => {
      it('未选文件是 idle；loading 优先；error 次之', () => {
        const sel = item();
        expect(fileDiffState({ selected: null, loading: true, error: 'x', file: null })).toBe('idle');
        expect(fileDiffState({ selected: sel, loading: true, error: 'x', file: null })).toBe('loading');
        expect(fileDiffState({ selected: sel, loading: false, error: 'svn 不可达', file: null })).toBe('error');
      });

      it('列表已知无内容（stored=false / isBinary / skipped）→ noContent，且不依赖响应（面板对它们根本不发请求）', () => {
        for (const over of [{ stored: false }, { isBinary: true }, { skipped: true }] as const) {
          expect(fileDiffState({ selected: item(over), loading: false, error: '', file: null }), JSON.stringify(over)).toBe('noContent');
        }
        // 即使响应先到了（缓存里翻出旧行），答案也不变：这三类的 hunks 本来就是空的
        expect(fileDiffState({ selected: item({ isBinary: true }), loading: false, error: '', file: diff({ isBinary: true }) })).toBe('noContent');
      });

      it('isTruncated 不进 noContent：已存部分照样可评审 → ready（尾部提示由面板负责，DiffViewer 另有 2000 行显示截断）', () => {
        expect(fileDiffState({ selected: item({ isTruncated: true }), loading: false, error: '', file: diff({ isTruncated: true, hunks: [HUNK] }) })).toBe('ready');
      });

      it('拉回来的差异零 hunk（空文件改动等）→ noContent；有 hunk → ready', () => {
        const sel = item();
        expect(fileDiffState({ selected: sel, loading: false, error: '', file: diff() })).toBe('noContent');
        expect(fileDiffState({ selected: sel, loading: false, error: '', file: diff({ hunks: [HUNK] }) })).toBe('ready');
      });
    });

    it('noContentReason：几种来源各是不同的话，不能都叫「无差异」', () => {
      expect(noContentReason(item({ stored: false }), null)).toContain('纯属性变更');
      expect(noContentReason(item({ isBinary: true }), null)).toContain('二进制');
      expect(noContentReason(item({ skipped: true }), null)).toContain('超预算');
      expect(noContentReason(item(), diff())).toContain('没有可显示');
    });

    it('fileDiffErrorText：503 沿用「SVN 不可达」口径；404 是「无文本差异」不是出错；其余兜底', () => {
      expect(fileDiffErrorText(503)).toBe('差异暂不可用：SVN 不可达（503），可稍后重试');
      expect(fileDiffErrorText(404)).toBe('该文件在此评审中无文本差异');
      expect(fileDiffErrorText(500)).toBe('差异加载失败');
      expect(fileDiffErrorText(undefined)).toBe('差异加载失败');
    });
  });
});

/**
 * 历史 diff 详情页的清单适配（CommitDiffView）：DiffFileDto → 树所需行形态。
 * 历史落库无二进制/截断/跳过语义，状态位按全「正常」补齐即可原样复用评审树纯函数。
 */
describe('历史 diff 详情页适配', () => {
  const diff = (over: Partial<DiffFileDto> = {}): DiffFileDto => ({
    path: 'a.c', additions: 3, deletions: 4, hunks: [], ...over,
  });

  it('diffFilesToItems：path/±N 原样保留，四个落库状态位全为正常值（无徽标、树/统计可直接复用）', () => {
    const items = diffFilesToItems([diff({ path: 'x/y.c', additions: 7 })]);
    expect(items).toEqual([
      { path: 'x/y.c', additions: 7, deletions: 4, hunks: [], isBinary: false, isTruncated: false, skipped: false, stored: true },
    ]);
    expect(fileRowBadges(items[0])).toEqual([]);
    expect(filesSummary(items)).toEqual({ count: 1, additions: 7, deletions: 4 });
    // 适配结果可直接建树（与评审面板同一套函数吃同一形状）
    expect(buildFileTree(items)).toHaveLength(1);
  });

  it('diffFilesToItems：不改入参（新数组新对象），空清单给空数组', () => {
    const src = [diff()];
    const out = diffFilesToItems(src);
    expect(out[0]).not.toBe(src[0]);
    expect('stored' in src[0]).toBe(false);   // 原始 DiffFileDto 上没有补的状态位
    expect(diffFilesToItems([])).toEqual([]);
  });
});

describe('aiBatchNotice（分批评审提示条，ai-review-batching）', () => {
  const batch = (over: Partial<AiBatchSummary>): AiBatchSummary => ({
    threshold: 4096, maxBatches: 4, batches: 3, succeeded: 3, failed: [], uncovered: [], oversized: [], ...over,
  });

  it('null（小提交/存量行）→ null，不渲染', () => {
    expect(aiBatchNotice(null)).toBeNull();
  });

  it('全成功：本提交改动较大，AI 分 N 批评审；uncovered 非空追加「X 个文件未覆盖」', () => {
    expect(aiBatchNotice(batch({}))).toBe('本提交改动较大，AI 分 3 批评审');
    expect(aiBatchNotice(batch({ uncovered: ['z/late.c', 'y/late.c'] })))
      .toBe('本提交改动较大，AI 分 3 批评审，2 个文件未覆盖');
  });

  it('partial：AI 分 N 批评审，M/N 批成功；uncovered 非空再追加（X 个文件未覆盖）', () => {
    expect(aiBatchNotice(batch({ succeeded: 2, failed: [{ index: 1, error: 'boom' }] })))
      .toBe('AI 分 3 批评审，2/3 批成功');
    expect(aiBatchNotice(batch({ succeeded: 2, failed: [{ index: 0, error: 'x' }], uncovered: ['z.c'] })))
      .toBe('AI 分 3 批评审，2/3 批成功（1 个文件未覆盖）');
  });

  it('oversized 非空 → 追加「其中 K 个超大文件内容有截断」', () => {
    expect(aiBatchNotice(batch({ oversized: ['big.c'] })))
      .toBe('本提交改动较大，AI 分 3 批评审；其中 1 个超大文件内容有截断');
  });
});

describe('AI 意见过滤 / 采纳 / 编辑权限（review-detail-ux）', () => {
  const ai = (over: Partial<ReviewComment>) =>
    comment({ source: 'ai', authorId: null, authorName: null, engine: 'llm-rag', ...over });
  const human = (over: Partial<ReviewComment>) => comment({ source: 'human', ...over });

  it('severity 从正文前缀解析；无前缀按 info 兜底', () => {
    expect(aiCommentSeverity(ai({ body: '[error] boom' }))).toBe('error');
    expect(aiCommentSeverity(ai({ body: '[warn] hm' }))).toBe('warn');
    expect(aiCommentSeverity(ai({ body: '[info] tip' }))).toBe('info');
    expect(aiCommentSeverity(ai({ body: '无前缀' }))).toBe('info');
  });

  it('过滤语义是 >=：选 warn 显示 error + warn，隐藏 info', () => {
    const list = [
      ai({ id: 1, body: '[error] e' }),
      ai({ id: 2, body: '[warn] w' }),
      ai({ id: 3, body: '[info] i' }),
    ];
    expect(visibleAiComments(list, { filter: 'warn', ignored: new Set() }).map((c) => c.id)).toEqual([1, 2]);
    expect(visibleAiComments(list, { filter: 'error', ignored: new Set() }).map((c) => c.id)).toEqual([1]);
    expect(visibleAiComments(list, { filter: 'all', ignored: new Set() }).map((c) => c.id)).toEqual([1, 2, 3]);
  });

  it('已忽略的条目退出可见集合；人工评论不进入 AI 过滤集合', () => {
    const list = [ai({ id: 1, body: '[error] e' }), human({ id: 2, body: '[error] human' })];
    expect(visibleAiComments(list, { filter: 'all', ignored: new Set([1]) })).toEqual([]);
  });

  it('采纳正文带来源前缀，AI 原文用引用格式并以空行分隔采纳评论；超长时截断到 4000 并保留省略号', () => {
    expect(adoptedCommentBody('llm-rag', '[warn] x')).toBe('采纳自 AI（llm-rag）：\n\n> [warn] x');
    expect(adoptedCommentBody(null, 'x')).toBe('采纳自 AI（未知引擎）：\n\n> x');
    expect(adoptedCommentPrefix('llm-rag')).toBe('采纳自 AI（llm-rag）：');
    expect(adoptedCommentPrefix(null)).toBe('采纳自 AI（未知引擎）：');
    expect(adoptedCommentBody('llm-rag', '[warn] x', '  请修复空指针问题  '))
      .toBe('采纳自 AI（llm-rag）：\n\n> [warn] x\n\n请修复空指针问题');
    const long = adoptedCommentBody('llm-rag', 'x'.repeat(4000));
    expect(long).toHaveLength(4000);
    expect(long.endsWith('…')).toBe(true);
    // 带评论且原文过长：优先保留评论，只裁剪原文
    const longWithNote = adoptedCommentBody('llm-rag', 'x'.repeat(4000), '请修复');
    expect(longWithNote).toHaveLength(4000);
    expect(longWithNote.endsWith('\n\n请修复')).toBe(true);
    expect(longWithNote).toContain('…\n\n请修复');
    // 任意前缀重建（编辑已采纳评论时保留原来源前缀，不重新猜引擎）
    expect(buildAdoptedCommentBody('采纳自 AI（claude-headless）：', 'a\nb', 'c'))
      .toBe('采纳自 AI（claude-headless）：\n\n> a\n> b\n\nc');
  });

  it('采纳正文解析：新格式可按引用块还原多行 AI 原文与采纳评论，普通评论不是采纳评论', () => {
    const raw = '[warn] 第一行\n\n第二行 > 保留';
    const body = adoptedCommentBody('llm-rag', raw, '请修复\n注意空指针');
    expect(parseAdoptedCommentBody(body)).toEqual({
      prefix: '采纳自 AI（llm-rag）：', aiBody: raw, comment: '请修复\n注意空指针',
    });
    expect(parseAdoptedCommentBody(adoptedCommentBody('llm-rag', raw))).toEqual({
      prefix: '采纳自 AI（llm-rag）：', aiBody: raw, comment: '',
    });
    expect(parseAdoptedCommentBody('普通评论\n> 不是采纳')).toBeNull();
    expect(parseAdoptedCommentBody('采纳自 AI（llm-rag）：没有换行')).toBeNull();
  });

  it('采纳正文解析：兼容旧格式（无引用标记）按已知 AI 原文切分，无匹配时整段兜底为 AI 引用', () => {
    const legacyWithNote = '采纳自 AI（llm-rag）：\n[warn] x\n\n补充：这里还要看空指针';
    expect(parseAdoptedCommentBody(legacyWithNote, ['[warn] x'])).toEqual({
      prefix: '采纳自 AI（llm-rag）：', aiBody: '[warn] x', comment: '补充：这里还要看空指针',
    });
    expect(parseAdoptedCommentBody('采纳自 AI（llm-rag）：\n[warn] x', ['[warn] x'])).toEqual({
      prefix: '采纳自 AI（llm-rag）：', aiBody: '[warn] x', comment: '',
    });
    expect(parseAdoptedCommentBody('采纳自 AI（llm-rag）：\n旧内容', [])).toEqual({
      prefix: '采纳自 AI（llm-rag）：', aiBody: '旧内容', comment: '',
    });
  });

  it('已采纳判定：同锚点 + 同正文前缀 + 当前用户（AI 重跑换 id 后仍成立）', () => {
    const a = ai({ id: 1, path: 'a.c', line: 3, body: '[warn] x' });
    const adopted = human({
      id: 2, authorId: 7, path: 'a.c', line: 3, body: adoptedCommentBody('llm-rag', '[warn] x'),
    });
    expect(isAiCommentAdopted(a, [adopted], 7)).toBe(true);
    expect(isAiCommentAdopted(a, [adopted], 8)).toBe(false);
    expect(isAiCommentAdopted(a, [], 7)).toBe(false);
    expect(isAiCommentAdopted(a, [adopted], null)).toBe(false);
  });

  it('已采纳判定：补充/修改过正文（保留来源前缀）仍算已采纳；前缀不符或锚点不同不算', () => {
    const a = ai({ id: 1, path: 'a.c', line: 3, engine: 'llm-rag', body: '[warn] x' });
    const supplemented = human({
      id: 2, authorId: 7, path: 'a.c', line: 3,
      body: `${adoptedCommentBody('llm-rag', '[warn] x')}\n\n补充：这里还要看空指针`,
    });
    expect(isAiCommentAdopted(a, [supplemented], 7)).toBe(true);
    // 不同引擎的前缀不算（避免另一引擎的采纳误判为本条）
    const otherEngine = human({ id: 3, authorId: 7, path: 'a.c', line: 3, body: '采纳自 AI（claude-headless）：\nx' });
    expect(isAiCommentAdopted(a, [otherEngine], 7)).toBe(false);
    // 普通人工评论不算已采纳
    expect(isAiCommentAdopted(a, [human({ id: 4, authorId: 7, path: 'a.c', line: 3, body: '我自己的意见' })], 7)).toBe(false);
    // 同前缀但锚点不同不算
    const otherAnchor = human({ id: 5, authorId: 7, path: 'b.c', line: 3, body: adoptedCommentBody('llm-rag', '[warn] x') });
    expect(isAiCommentAdopted(a, [otherAnchor], 7)).toBe(false);
  });

  it('AI 意见严重度摘要：按条数统计 error/warn/info，非 AI 评论不计入', () => {
    const list = [
      ai({ id: 1, body: '[error] e' }),
      ai({ id: 2, body: '[warn] w' }),
      ai({ id: 3, body: '[warn] w2' }),
      ai({ id: 4, body: '[info] i' }),
      ai({ id: 5, body: '无前缀按 info 兜底' }),
      human({ id: 6, body: '[error] 人工的 error 不计入' }),
    ];
    expect(aiSeveritySummary(list)).toEqual({ total: 5, error: 1, warn: 2, info: 2 });
    expect(aiSeveritySummary([])).toEqual({ total: 0, error: 0, warn: 0, info: 0 });
  });

  it('编辑权限：仅作者本人，且评审未终态', () => {
    const c = human({ authorId: 7 });
    expect(canEditComment(c, 'pending', 7)).toBe(true);
    expect(canEditComment(c, 'reviewing', 7)).toBe(true);
    expect(canEditComment(c, 'approved', 7)).toBe(false);
    expect(canEditComment(c, 'rejected', 7)).toBe(false);
    expect(canEditComment(c, 'pending', 8)).toBe(false);
    expect(canEditComment(c, 'pending', null)).toBe(false);
    expect(canEditComment(ai({ authorId: null }), 'pending', 7)).toBe(false);
  });
});

describe('diff 行内评论分组（review-detail-inline-comments）', () => {
  it('按 path#line 分组且保持写入顺序；整体评论不进入分组', () => {
    const list = [
      comment({ id: 1, path: 'a.c', line: 3, body: 'h1' }),
      comment({ id: 2, path: 'a.c', line: 3, source: 'ai', authorId: null, body: 'ai1' }),
      comment({ id: 3, path: 'a.c', line: 4, body: 'h2' }),
      comment({ id: 4, path: null, line: null, body: 'overall' }),
    ];
    const map = commentsByAnchor(list);
    expect(map.get(anchorKey('a.c', 3))?.map((c) => c.id)).toEqual([1, 2]);
    expect(map.get(anchorKey('a.c', 4))?.map((c) => c.id)).toEqual([3]);
    expect(map.size).toBe(2);
  });
});
