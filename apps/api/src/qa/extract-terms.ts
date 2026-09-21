import { QA_EXTRACT_MAX_TERMS } from '@kb/shared';
import type { QaTermDictEntry } from '@kb/shared';

/**
 * §5.1 提词的纯函数：LLM 提词输出解析 + 失败时的启发式兜底切词 + 术语词典注入段。
 * 调用方是 qa.service（T9）：`parseTermsJson` 合法 → 直接用；
 * llm 缺失 / 调用失败 / 返回非法 → `heuristicTerms` 兜底 + 记一条 extract 审计（提词不重试）。
 */

/** 问题里的英文 token：字母/下划线开头、总长至少 2（单字符检索只会带来噪声，还占 top 词配额） */
const EN_TOKEN = /[A-Za-z_][A-Za-z0-9_]{1,}/g;

/** 纯大写（可含数字）段是缩写词：小写化后再当检索词（C 代码里 DISK 这类词以小写出现的概率远高于全大写） */
const IS_ACRONYM = /^[A-Z0-9]+$/;

/**
 * 启发式切词：抽出问题里的英文 token，按 snake_case 边界拆段。
 *
 * 段的归一形态与简报唯一实测用例对齐：`picStore_DISK` → `['picStore', 'disk']`——
 * 纯大写段（`DISK`）视为缩写词小写化；混合大小写段（`picStore`）整体保留为一个词
 * （它本身就是代码库里真实可检索的符号片段）。去重按小写键（大小写变体不重复占
 * `QA_EXTRACT_MAX_TERMS` 配额），按出现顺序取前 `QA_EXTRACT_MAX_TERMS` 个。
 *
 * 纯中文问题 → `[]`：兜底命中注定差是 §5.1 的明文语义，**不是失败**——T9 会照常走
 * 检索，检索空走「未找到」的正常终态。
 */
export function heuristicTerms(question: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of question.match(EN_TOKEN) ?? []) {
    for (const seg of token.split('_')) {
      if (seg.length === 0) continue;
      const term = IS_ACRONYM.test(seg) ? seg.toLowerCase() : seg;
      const key = term.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      terms.push(term);
      if (terms.length >= QA_EXTRACT_MAX_TERMS) return terms;
    }
  }
  return terms;
}

/**
 * LLM 提词输出解析：只接受「非空字符串组成的非空数组」，成功则截断到前
 * `QA_EXTRACT_MAX_TERMS` 个；任何非法（非 JSON / 非数组 / 含非字符串项 / 空）→ `null`，
 * 由调用方走启发式兜底。刻意不做容错抠取（剥代码围栏、正则捞词之类）：提词输出格式
 * 是提示词契约的一部分，格式漂移应当显式降级 + 审计，而不是静默猜出一份词表。
 */
export function parseTermsJson(raw: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  for (const item of parsed) {
    if (typeof item !== 'string' || item.length === 0) return null;
  }
  // 上面已逐项校验 typeof，这里收窄为 string[]
  return (parsed as string[]).slice(0, QA_EXTRACT_MAX_TERMS);
}

/**
 * 术语词典注入段（`KB_QA_TERM_DICT`）：拼在提词 system 末尾的**追加段**——只动 system，
 * 不污染用户问题原文（问题会进历史指纹与缓存键，原文必须保持用户手写形态）。
 *
 * 为什么需要：中文问题 → 英文标识符是提词最薄弱的场景（fgv100 实测：「录像存储的流程」
 * 提不出有效英文检索词，或提成 video/save 一类泛词，libStore/StoreMgr.c 等核心代码进
 * 不了上下文）；词典把「录像→record,store」这类业务对照直接喂给提词模型。英文词须对
 * 目标代码库真实可检索（词条由运维按项目验证后配置，示例见 ops/.env.example）。
 * 空词典 → ''（调用方不追加任何内容，行为与无词典完全一致）。
 */
export function termDictSection(dict: QaTermDictEntry[]): string {
  if (dict.length === 0) return '';
  const pairs = dict.map((e) => `${e.zh}→${e.en.join(',')}`).join('；');
  return `业务术语对照表（问题含义匹配左侧词时，把对应的右侧英文词加入输出）：${pairs}`;
}
