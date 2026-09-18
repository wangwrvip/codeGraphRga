import { FINDING_SEVERITIES, type Finding } from '@kb/shared';

/**
 * 从 LLM 文本里抠出 `Finding[]`（纯函数）。
 *
 * 三种结果语义不同，调用方（`LlmRagReviewer`）靠它们决定重试与降级：
 * - **返回数组**（可能为空）：模型给了合法答案。空数组 = 「看过了，没问题」；
 * - **抛错**：根本不是 JSON 数组（寒暄、reasoning 占满、被截断）。这是失败，值得重试；
 * - **数组但项全非法**：返回空数组 + `dropped>0`。也算失败（模型编了 schema 外的字段），
 *   调用方按「解析不出任何 Finding」处理。
 *
 * 容忍 ```` ```json ```` 围栏与前后寒暄：模型不总听话，但因为这点小事整轮作废太浪费。
 * 抠取用「首个 `[` + 括号配对扫描」，一次性兼顾两者，且**不会**跨形状误抓。
 *
 * ⚠ **为什么不用正则**：`/\[[\s\S]*\]/` 在 `{"findings":[{...}]}` 上会贪到最后一个 `]`、
 * 把「对象包数组」这种**不符合模板**的输出悄悄解析成成功；改成非贪婪 `*?` 仍然会从
 * `[{` 一路扫到 `}]`（`{` 不在排除集里，`??` 对它无意义），照样静默成功。
 * 只有按 `[`/`]` 配对、并**在括号外遇到任何非空白字符就判失败**，才能把
 * 「对象包数组」正确地拦下来走重试。宁可能失败，不可静默接受一个我们看不懂的形状。
 */
export function parseFindings(raw: string): { findings: Finding[]; dropped: number } {
  const text = raw.trim();
  const body = extractArray(text);
  if (body === null) throw new Error('LLM 输出里没有 JSON 数组');

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    throw new Error(`LLM 输出的 JSON 无法解析：${String((e as Error).message).slice(0, 120)}`);
  }
  if (!Array.isArray(parsed)) throw new Error('LLM 输出的 JSON 不是数组');

  const findings: Finding[] = [];
  let dropped = 0;
  for (const item of parsed) {
    const f = toFinding(item);
    if (f === null) dropped++;
    else findings.push(f);
  }
  return { findings, dropped };
}

/**
 * 抠出「数组本身」的文本：从首个 `[` 按 `[`/`]` 配对扫描，遇到未闭合返回 null。
 *
 * 数组**外**允许：仅空白、Markdown 围栏行（```json / ```）、以及纯文本寒暄
 * ——这些都实测会遇到，为此整轮作废太浪费。**不允许**出现别处的结构字符
 * （`{`/`}`/`"`），因为那说明模型给的形状不是模板要求的裸数组，由调用方当失败处理。
 */
function extractArray(text: string): string | null {
  const start = text.indexOf('[');
  if (start === -1) return null;

  // 字符串字面量里的括号不算数（message 里出现 `[` 很常见）
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end === -1) return null; // 括号没闭合（被截断的输出）

  if (!isTolerablePadding(text.slice(0, start)) || !isTolerablePadding(text.slice(end))) return null;
  return text.slice(start, end);
}

/** 数组之外的允许内容：空白 / 围栏行 / 不含结构字符的寒暄 */
function isTolerablePadding(text: string): boolean {
  if (/[{}\[\]]/.test(text)) return false;
  return text
    .split('\n')
    .every((l) => !/["{}]/.test(l));
}

/** 逐字段校验；任一项不合法返回 null（由调用方计入 dropped） */
function toFinding(item: unknown): Finding | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
  const o = item as Record<string, unknown>;

  // path 必填且非空：没有文件名的意见没法落到评审页的任何位置
  const path = typeof o.path === 'string' ? o.path.trim() : '';
  if (!path) return null;

  const message = typeof o.message === 'string' ? o.message.trim() : '';
  if (!message) return null;

  // severity 必须是平台词表里的等级；模型自造的 'fatal'/'critical' 一律丢弃而非降级成 info
  // （把 error 悄悄降成 info 会改变页面上的告警强度，比丢掉这条更危险）
  const severity = typeof o.severity === 'string' ? o.severity : '';
  if (!FINDING_SEVERITIES.includes(severity as (typeof FINDING_SEVERITIES)[number])) return null;

  // line 非法只丢**锚点**不丢**意见**：整条意见的价值在 message 里，行号只是定位
  const line = Number.isInteger(o.line) && (o.line as number) >= 1 ? (o.line as number) : null;

  const evidence = typeof o.evidence === 'string' && o.evidence.trim() !== '' ? o.evidence.trim() : undefined;

  return { path, line, severity: severity as Finding['severity'], message, ...(evidence === undefined ? {} : { evidence }) };
}
