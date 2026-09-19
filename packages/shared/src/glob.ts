import { normalizeRelPath } from './linkify';

/**
 * glob 匹配器：订阅过滤（`subscriptions.path_pattern`）与评审路由**共用同一个实现**
 * （design §3.3），避免同一条 pattern 在「通知」与「自动建评审」两处解释不同。
 *
 * 语义（写死，勿扩展——管理端校验与匹配必须严格同口径）：
 * - `**` 后紧跟 `/` 时匹配**零或多层**目录（等价于可选的多层目录前缀，与 gitignore /
 *   minimatch / bash globstar 一致；管理端手写 pattern 的人按这套直觉写，漏匹配正好落在
 *   本 change 认定的最坏失败「哑」上——该通知没通知）；
 * - 其余位置的 `**` 跨目录（直译为 `.*`）、`*` 不跨 `/`、`?` 匹配单个非 `/` 字符；
 * - 其余字符（含 `.` `+` `(` `)` 等正则元字符）一律按字面量转义；
 * - pattern 以 `/` 结尾等价于 `<pattern>**`；
 * - 空 pattern = 订阅整个项目，恒命中；
 * - 匹配目标是「变更文件的项目相对 POSIX 路径」，且**对该路径的各级父目录同样判定**
 *   （目录前缀语义：`app/video` 与 `app/video/**` 都命中 `app/video/a.c`）。
 *
 * 刻意不支持 `{}` / `[]`：管理端 `isValidPattern` 直接把它们判为非法，
 * 「不支持」在写入前就暴露，而不是留到匹配时静默不命中。
 */

/** pattern 长度上限：管理端校验与匹配共用同一口径 */
export const MAX_PATTERN_LENGTH = 512;

/**
 * `**` 组数上限：**灾难性回溯的可用性防线，不是性能微调**（N-4）。
 *
 * `**` 每次编译成 `.*` 或一个「任意字符零或多 + 斜杠」的可选分组，k 组串起来时正则引擎要在
 * 「路径的 m 段如何分配给 k 个可选前缀」上穷举，**失败**路径上是组合级爆炸。仓内
 * `packages/shared/dist/glob.js` 实测（30 段路径、长度全在 512 之内）：
 *
 * | `**` 组数 | 单次 matchPath |
 * |---|---|
 * | 4 | 3.4ms |
 * | 6 | 121ms |
 * | 8 | 2,859ms |
 * | 10 | 50,996ms |
 *
 * 而 `POST /subscriptions` 对**任何登录用户**开放，通知与评审两个 worker 又都是 `concurrency: 1`
 * —— 一个低权用户写出 10 组 `**` 就能让所有人的通知与评审路由各停摆一分钟以上。原实现只卡长度：
 * 512 字符内可塞 170 组。故在**写入口**对 `**` 组数设上限，超限 400、不进匹配。
 *
 * ⚠ **这只是把 `**` 这一条通道卡住，不等于「接受集上有界」**（审查实测，勿据本注释高估）：
 * - **单星 `*`/`?` 的重复仍是通道**：`'?*'.repeat(10) + 'z'`（21 字符，合法且不超任何上限）
 *   在**长单段名**上单次匹配 **>30s**；`'*a'.repeat(10) + 'z'` 在 35 个 `a` 的段上 3.6s。
 * - **上限内也非无界**：4 组 `**`（后接斜杠，共 15 字符、合法）在 **200 段**路径上 ~18s。
 * - 两者还相乘（4 组 `**` + 10 组 `*a` 在深路径上 ~17s）。
 *
 * ⇒ 触发条件从「常见 30 段路径」收窄到「**需要配合的异常路径**」（超深目录 / 长且多 `a` 的单段名），
 * 而这类路径通常要**有 SVN 提交权**才能造出来（或项目恰好存在），故严重度由「任何登录用户可单方面冻结」
 * 降为「需配合条件」。**要真正封住，需再对单星/`?` 也设组数上限，或给匹配层加回溯预算**——尚未做。
 *
 * 取 4 而不是更小：正常写法只用 1–2 组（见 glob.spec.ts 里的既有形态），4 组纯属冗余余量；
 * 取更大则 6 组已是百毫秒级，两处 worker 每轮都要同步跑匹配，不该在这个量级留余地。
 *
 * 裸 `**`（不跟 `/`）**同样计入**：它编译成 `.*`，在失败路径上一样是指数回溯。
 */
export const MAX_GLOBSTAR_COUNT = 4;

/** 正则元字符（与 `**`/`*`/`?` 之外的字符一起按字面量转义） */
const REGEX_META = /[.*+?^${}()|[\]\\]/g;

/** 把 glob 编译成正则：只认 `**`、`*`、`?`，其余字符转义；整体 `^...$` 锚定 */
function compile(pattern: string): RegExp {
  let body = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          // `**/` = 零或多层目录（标准 glob 语义，见文件头）。直译 `.*` 会让 `a/**/b` 漏掉 `a/b`。
          body += '(?:.*/)?';
          i += 2; // 连同后面的 '/' 一起消费
        } else {
          body += '.*';
          i += 1;
        }
      } else {
        body += '[^/]*';
      }
    } else if (ch === '?') {
      body += '[^/]';
    } else {
      body += ch.replace(REGEX_META, '\\$&');
    }
  }
  return new RegExp(`^${body}$`);
}

/** pattern 与路径都按 POSIX 相对路径归一（反斜杠→斜杠、折叠重复斜杠、剥离首部斜杠） */
function normalizePattern(pattern: string): string {
  return normalizeRelPath(pattern);
}

/** 单个文件/目录路径是否命中 pattern（空 pattern 恒 true） */
export function matchPath(pattern: string, relPath: string): boolean {
  const normalized = normalizePattern(pattern);
  if (normalized === '') return true;
  // 以 '/' 结尾等价于 '<pattern>**'
  const re = compile(normalized.endsWith('/') ? `${normalized}**` : normalized);

  const segments = normalizeRelPath(relPath).split('/').filter((s) => s !== '');
  // 依次拿「完整路径」「各级父目录」去匹配，实现目录前缀命中
  for (let end = segments.length; end > 0; end -= 1) {
    if (re.test(segments.slice(0, end).join('/'))) return true;
  }
  return false;
}

/** 任一文件命中即 true；pattern 为空串（订阅整个项目）恒 true */
export function matchAny(pattern: string, relPaths: string[]): boolean {
  if (normalizePattern(pattern) === '') return true;
  return relPaths.some((p) => matchPath(pattern, p));
}

/** 是否含 C0 控制字符或 DEL：写进 pattern 只会带来展示与日志上的意外，直接判非法 */
function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** `**` 的出现次数（裸 `**` 与 `**` 后跟 `/` 都算一组，两者都会编译出可回溯的量词） */
function countGlobstars(pattern: string): number {
  let count = 0;
  for (let i = 0; i < pattern.length - 1; i += 1) {
    if (pattern[i] === '*' && pattern[i + 1] === '*') {
      count += 1;
      i += 1; // 三连 `***` 只算一组（与 compile 的消费口径一致：`**` 优先成对吃掉）
    }
  }
  return count;
}

/**
 * 管理端校验 pattern 合法性：空串合法（= 整项目）。
 *
 * 拒绝：
 * - 超长（`MAX_PATTERN_LENGTH`）；
 * - 控制字符（NUL/换行等）与未支持的 `{` / `[`（不支持就该在写入前暴露，而不是留到匹配时静默不命中）；
 * - **`**` 组数超限**（`MAX_GLOBSTAR_COUNT`）：见该常量的注释，这是可用性防线；
 * - 首尾空格：`matchPath` 不做 trim，`'app/** '` 只会永远不命中（哑）；
 * - `.` / `..` 路径段：按字面量进正则，永远不可能命中真实的项目相对路径（哑）；
 * - **非空但归一后为空**的 pattern（如 `'/'`）：`normalizeRelPath` 会把它折成空串，而空串的语义是
 *   「订阅整个项目」——写入口的**语义反转**：用户以为限定了一个路径，实际订阅面扩到最大。
 *
 * 保留：以 `/` 结尾（等价于 `<pattern>**`）与段内空格（合法文件名）——两类都是既有语义。
 */
export function isValidPattern(pattern: string): boolean {
  if (typeof pattern !== 'string') return false;
  if (pattern.length > MAX_PATTERN_LENGTH) return false;
  if (hasControlChar(pattern)) return false;
  if (/[{\[]/.test(pattern)) return false;
  if (countGlobstars(pattern) > MAX_GLOBSTAR_COUNT) return false;
  if (pattern !== pattern.trim()) return false;
  // 归一后为空 = 整项目订阅：只有**原样就是空串**才允许（订阅整个项目），
  // 其它能折成空串的写法（'/'、'//'）都是语义反转
  const normalized = normalizePattern(pattern);
  if (pattern !== '' && normalized === '') return false;
  // `.` / `..` 段：匹配层把它按字面量转义，永不命中真实相对路径
  if (normalized.split('/').some((seg) => seg === '.' || seg === '..')) return false;
  return true;
}
