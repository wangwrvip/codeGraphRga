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

/**
 * 管理端校验 pattern 合法性：空串合法（= 整项目）。
 * 拒绝：超长、控制字符（NUL/换行等）、以及未支持的 `{` / `[`（不支持就该在写入前暴露，
 * 而不是留到匹配时静默不命中）。
 */
export function isValidPattern(pattern: string): boolean {
  if (typeof pattern !== 'string') return false;
  if (pattern.length > MAX_PATTERN_LENGTH) return false;
  if (hasControlChar(pattern)) return false;
  if (/[{\[]/.test(pattern)) return false;
  return true;
}
