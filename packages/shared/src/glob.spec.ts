import { describe, expect, it } from 'vitest';
import { isValidPattern, matchAny, matchPath } from './glob';

describe('glob：订阅过滤与评审路由共用的匹配器', () => {
  it('** 跨目录', () => {
    expect(matchPath('app/**', 'app/a/b/c.c')).toBe(true);
    expect(matchPath('app/**', 'app/a.c')).toBe(true);
  });

  it('* 不跨目录', () => {
    expect(matchPath('app/*.c', 'app/a/b.c')).toBe(false);
    expect(matchPath('app/*.c', 'app/b.c')).toBe(true);
  });

  it('? 匹配单个字符', () => {
    expect(matchPath('app/?.c', 'app/a.c')).toBe(true);
    expect(matchPath('app/?.c', 'app/ab.c')).toBe(false);
  });

  it('目录前缀命中：pattern 指向目录时命中其下全部文件', () => {
    expect(matchPath('app/video', 'app/video/x.c')).toBe(true);
    expect(matchPath('app/video/', 'app/video/deep/x.c')).toBe(true);
  });

  it('空 pattern 恒 true（订阅整个项目）', () => {
    expect(matchPath('', 'app/a.c')).toBe(true);
    expect(matchPath('', '')).toBe(true);
  });

  it('不误命中前缀同名目录', () => {
    expect(matchPath('app/video/**', 'app/videox/a.c')).toBe(false);
    expect(matchPath('app/video', 'app/videox/a.c')).toBe(false);
  });

  it('正则元字符按字面转义（只认 ** * ? 三种元字符）', () => {
    expect(matchPath('app/a+b.c', 'app/a+b.c')).toBe(true);
    expect(matchPath('app/a+b.c', 'app/aab.c')).toBe(false); // '+' 未转义就会命中
    expect(matchPath('app/a.c', 'app/abc')).toBe(false); // '.' 是字面点，不是「任意字符」
    expect(matchPath('app/(x).c', 'app/(x).c')).toBe(true);
    expect(matchPath('app/(x).c', 'app/x.c')).toBe(false);
  });

  it('** 后紧跟 / 时匹配零层或多层目录（标准 glob 语义，T9 审查 I-1 裁决）', () => {
    // 语义决策留痕：本实现曾把 ** 直译为 .*，于是 'app/**/x.c' 不命中 'app/x.c'、'**/*.c' 漏掉根级 a.c。
    // 使用者（管理端手写 pattern 的人）的直觉来自 gitignore / minimatch / bash globstar，三者都是「零或多层」；
    // 漏匹配正好落在本 change 认定的最坏失败「哑」上（该通知没通知），且该匹配器与评审路由共用。
    // 故改为标准语义：'**/' → '(?:.*/)?'。该用例保留（这里曾有语义决策），只把断言改为标准语义。
    expect(matchPath('app/**/x.c', 'app/x.c')).toBe(true); // 零层
    expect(matchPath('app/**/x.c', 'app/a/x.c')).toBe(true); // 一层
    expect(matchPath('app/**/x.c', 'app/a/b/x.c')).toBe(true); // 多层
    expect(matchPath('app/**/x.c', 'app/a/b/y.c')).toBe(false); // 仍需以 x.c 收口，不吞并相邻字面量
    expect(matchPath('**/*.c', 'a.c')).toBe(true); // 根级文件
    expect(matchPath('**/*.c', 'app/a.c')).toBe(true);
    expect(matchPath('**/video/**', 'video/a.c')).toBe(true); // 目录本身在根级
    expect(matchPath('**/video/**', 'app/video/a.c')).toBe(true);
    expect(matchPath('**/video/**', 'app/videox/a.c')).toBe(false);
  });

  it('** 不紧跟 / 时仍是「跨目录的任意字符」', () => {
    expect(matchPath('app/**', 'app/a/b/c.c')).toBe(true);
    expect(matchPath('app/**', 'app/a.c')).toBe(true);
    expect(matchPath('app/**/x.c', 'app/a.c')).toBe(false); // '**/' 之外的字面量仍须命中
  });

  it('路径与 pattern 都按 POSIX 相对路径归一（反斜杠/首部斜杠/重复斜杠）', () => {
    expect(matchPath('app/video/**', '/app/video/a.c')).toBe(true);
    expect(matchPath('app/video/**', 'app//video/a.c')).toBe(true);
    expect(matchPath('app\\video\\**', 'app/video/a.c')).toBe(true);
  });

  it('matchAny：任一命中即 true；非空 pattern + 无文件为 false；空 pattern 恒 true', () => {
    expect(matchAny('app/**', ['x/y.c', 'app/a.c'])).toBe(true);
    expect(matchAny('app/**', ['x/y.c'])).toBe(false);
    expect(matchAny('app/**', [])).toBe(false);
    expect(matchAny('', ['x/y.c'])).toBe(true);
    expect(matchAny('', [])).toBe(true);
  });

  it('isValidPattern：空串与三种元字符合法；NUL/控制符/超长/未支持元字符非法', () => {
    expect(isValidPattern('')).toBe(true);
    expect(isValidPattern('app/**')).toBe(true);
    expect(isValidPattern('app/*.c')).toBe(true);
    expect(isValidPattern('app/?.c')).toBe(true);
    expect(isValidPattern('a'.repeat(512))).toBe(true); // 恰为上限 → 合法
    expect(isValidPattern('a'.repeat(513))).toBe(false);
    expect(isValidPattern('app/' + String.fromCharCode(0))).toBe(false);
    expect(isValidPattern('app/a\nb')).toBe(false);
    expect(isValidPattern('app/{a,b}')).toBe(false); // 不支持 {} （管理端直接判非法）
    expect(isValidPattern('app/[ab].c')).toBe(false); // 不支持 []
  });
});

/**
 * N-4：`**` 组数上限 —— 灾难性回溯是一个**可用性攻击面**，不是性能注释。
 *
 * 双星斜杠编译成一个**可选分组**（任意字符零或多个、后接一个斜杠），k 组串起来时正则引擎
 * 要在「路径的 m 段如何分配给 k 个可选前缀」上穷举，失败路径上是组合级爆炸。
 * 仓内 `packages/shared/dist/glob.js` 实测（30 段路径）：
 *
 * | 双星斜杠组数 | 单次 matchPath |
 * |---|---|
 * | 4 | 3.4ms |
 * | 6 | 121ms |
 * | 8 | 2,859ms |
 * | 10 | 50,996ms |
 *
 * 而 `isValidPattern` 原先只卡长度：512 字符内**放行 170 组**（511 字符），单次匹配即可让
 * 通知/评审链路各停摆数十秒——两者的 worker 都是 `concurrency: 1`，`POST /subscriptions`
 * 又对**任何登录用户**开放 ⇒ 低权用户一个人就能冻结所有人的通知与评审路由。
 *
 * 因此校验层必须给出**有界**的接受集：超限的 pattern 在写入口就 400，根本进不了匹配。
 */
describe('glob：`**` 组数上限（N-4 灾难性回溯防线）', () => {
  it('上限内（≤4 组）合法，超限（≥5 组）非法', () => {
    expect(isValidPattern('**/'.repeat(4) + 'x.c')).toBe(true); // 恰在上限
    expect(isValidPattern('**/'.repeat(5) + 'x.c')).toBe(false);
    // 常见写法都远在上限之内，收紧不影响正常使用
    expect(isValidPattern('**/*.c')).toBe(true);
    expect(isValidPattern('app/**/x/**')).toBe(true);
    expect(isValidPattern('**/video/**')).toBe(true);
  });

  it('裸 `**`（不跟 /）同样计入：它编译成 `.*`，失败路径上同样指数回溯', () => {
    expect(isValidPattern('a/' + '**/'.repeat(6))).toBe(false);
    expect(isValidPattern('**/**/**/**/**')).toBe(false); // 5 个裸 **
    expect(isValidPattern('a/**/**/**/**')).toBe(true);   // 恰 4 个
  });

  it('放行 170 组 `**/` 的攻击形态（审查者实测单次匹配 50s+）在写入口被拒', () => {
    const attack = '**/'.repeat(170) + 'x'; // 511 字符
    expect(attack.length).toBeLessThanOrEqual(512); // 长度限制拦不住它——这正是要单独设组数上限的原因
    expect(isValidPattern(attack)).toBe(false);
  });

  it('性能回归：**被接受**的最坏形态单次匹配在毫秒级（放宽上限会让这条先变红）', () => {
    // 用产品代码自己的判据找出「被接受的最大组数」——上限一旦被放宽，下面两处断言都会立刻变红，
    // 而不是等线上有人写出毒 pattern 才发现。断言的是「接受集有界」，不是某个具体实现细节。
    let n = 0;
    while (n < 64 && isValidPattern('**/'.repeat(n + 1) + 'x')) n += 1;
    expect(n).toBe(4);

    const pattern = '**/'.repeat(n) + 'x.c';
    const path = [...Array.from({ length: 30 }, (_, i) => `d${i}`), 'a.c'].join('/');

    const rounds = 20;
    const t0 = performance.now();
    for (let i = 0; i < rounds; i += 1) matchPath(pattern, path);
    const perCall = (performance.now() - t0) / rounds;

    expect(perCall).toBeLessThan(20);
  });
});

/**
 * M-1（与 N-4 同一个函数，顺手收紧）：原先的 `isValidPattern` 太弱，放行三类**语义与直觉相反**
 * 的 pattern，而它们都会静默地做错事：
 *
 * - `'/'`：`normalizeRelPath` 把它归一成空串，而空串的语义是「订阅整个项目」⇒
 *   用户以为自己限定了一个路径，实际订阅面**反转**成最大；
 * - `'./app/**'`、`'../x'`：`.`/`..` 段按字面量进正则，永远不可能命中真实的项目相对路径 ⇒ **哑**；
 * - 首尾空格：`matchPath` 不做 trim，`'app/** '` 同样永不命中 ⇒ **哑**。
 */
describe('glob：isValidPattern 收紧三类语义反转/永哑的 pattern（M-1）', () => {
  it("'/' 被拒（归一成空串 = 整项目订阅，写入口的语义反转）", () => {
    expect(isValidPattern('/')).toBe(false);
    expect(isValidPattern('//')).toBe(false);
    expect(isValidPattern('///')).toBe(false);
  });

  it('`.` / `..` 段被拒（按字面量进正则，永不命中真实相对路径）', () => {
    expect(isValidPattern('./app/**')).toBe(false);
    expect(isValidPattern('../app')).toBe(false);
    expect(isValidPattern('app/./x.c')).toBe(false);
    expect(isValidPattern('app/../x.c')).toBe(false);
  });

  it('首尾空格被拒（匹配层不 trim，带空格的 pattern 只会静默不命中）', () => {
    expect(isValidPattern('app/** ')).toBe(false);
    expect(isValidPattern(' app/**')).toBe(false);
    expect(isValidPattern(' ')).toBe(false);
    expect(isValidPattern('app/a b.c')).toBe(true); // 段内空格是合法文件名，不受影响
  });

  it('不误伤既有的合法形态：以 / 结尾仍是「<pattern>**」，反斜杠仍按路径归一', () => {
    expect(isValidPattern('app/video/')).toBe(true);
    expect(isValidPattern('app/video/**')).toBe(true);
  });
});
