import type { BatchRev, PlatformConfig } from '@kb/shared';
import { createLlmClient, type LlmClient } from '@kb/llm-client';

/** 摘要步骤的依赖面：`llm=null`（平台未配 KB_LLM_*）与 `enabled=false`（项目级开关）都是**正常降级** */
export interface SummarizeDeps {
  llm: LlmClient | null;
  enabled: boolean;
}

/** 摘要角色提示：只要一句话中文摘要（reasoning 由适配层丢弃，不在这里操心） */
const SYSTEM_PROMPT = '你是提交摘要助手，只输出一句话中文摘要';

/**
 * 调用方给定的「输出预算」。一句话摘要 128 足够；适配层按 `LLM_BUDGET_MULTIPLIER`(~4×)
 * 放大成 512 下发——放大那部分是留给推理模型烧 reasoning 的，不是让摘要变长。
 */
const SUMMARY_MAX_TOKENS = 128;

/** 摘要落进通知正文前的字符上限（与渲染层的行内上限同口径）：一条摘要不得独占整条消息 */
const SUMMARY_MAX_CHARS = 200;

/**
 * 逐 revision 生成一句话摘要（design §3.4 的「AI 摘要仅供参考」列）。
 *
 * 三条纪律：
 * 1. **失败即降级**：任一 revision 的调用失败（超时/限流/空 content）都只是「这条没有摘要」，
 *    退回原 message 展示，**整体不抛错**——摘要不能成为通知的失败面（design §10 把
 *    「LLM 质量」列为非验收依据，同理它的可用性也不该是验收前提）。
 * 2. **只写 `summary`，绝不覆盖 `message`**：原提交信息是事实来源，摘要只是参考。
 * 3. 串行逐条：一批 20 个 revision 同时压给内网端点只会互相挤兑、还更慢。
 */
export async function summarizeCommits(revs: BatchRev[], deps: SummarizeDeps): Promise<BatchRev[]> {
  const { llm, enabled } = deps;
  if (!enabled || !llm) return revs; // 未开启/未配置：原样返回（同一数组，零副作用）

  const out: BatchRev[] = [];
  for (const rev of revs) out.push(await summarizeOne(llm, rev));
  return out;
}

async function summarizeOne(llm: LlmClient, rev: BatchRev): Promise<BatchRev> {
  try {
    const answer = await llm.chat({ system: SYSTEM_PROMPT, user: rev.message, maxTokens: SUMMARY_MAX_TOKENS });
    const summary = answer.trim().slice(0, SUMMARY_MAX_CHARS);
    return summary === '' ? rev : { ...rev, summary };
  } catch {
    return rev;
  }
}

/**
 * 平台配置 → 适配层客户端（生产接线）。
 *
 * 三要素（baseUrl/apiKey/model）缺任一 → `null`：此时「不做摘要」是**正确行为**而不是错误，
 * 因此这里不抛错——否则未配 LLM 的部署会在 worker 构造期就起不来。
 * 三个字段在 config 层已把空串归一为 undefined（容器 `${VAR:-}` 的产物），这里只做真值判定。
 */
export function llmFromConfig(cfg: PlatformConfig): LlmClient | null {
  const { baseUrl, apiKey, model } = cfg.llm;
  if (!baseUrl || !apiKey || !model) return null;
  return createLlmClient({ baseUrl, apiKey, model, maxTokens: cfg.llm.maxTokens });
}
