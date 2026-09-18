import { describe, expect, it } from 'vitest';
import { loadPlatformConfig } from '@kb/shared';
import { llmFromConfig } from '../src/notify/summary';

/**
 * 真实端点冒烟：拿本机 `.env` 里的 KB_LLM_* 真打一次，验证设计 §5.1 的实测事实
 * （端点根 `{baseUrl}/v1`、`x-opencode-session` 必需、`reasoning_content` 不是答案、
 * 预算 ~4× 放大后能拿到非空 `content`）。
 *
 * **这是非验收依据**：设计 §10 已把「LLM 质量」列为非验收项——本用例只证明「能连上并拿到
 * 非空答案」，不断言任何内容。它跑不跑得通完全取决于出网条件（DNS / 代理 / 端点可用性），
 * 因此只在 `KB_IT=1` 且配了 `KB_LLM_BASE_URL` 时执行，其余情况整组跳过。
 */
const RUN = process.env.KB_IT === '1';

// 冒烟要等真实网络与推理，必须比单测的 60s 宽松；适配层自己的 deadline 是 LLM_REQUEST_TIMEOUT_MS
const SMOKE_TIMEOUT_MS = 150_000;

describe.skipIf(!RUN || !process.env.KB_LLM_BASE_URL)('真实端点冒烟：@kb/llm-client 打到 KB_LLM_BASE_URL', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const llm = llmFromConfig(cfg);

  it('配置可组装出客户端，且 health() === true', async () => {
    expect(cfg.llm.baseUrl).toBeTruthy(); // 跳过条件已保证；这里只在「跑了」时给出可读证据
    expect(llm).not.toBeNull();

    await expect(llm?.health()).resolves.toBe(true);
  }, SMOKE_TIMEOUT_MS);

  it('chat() 返回非空字符串（不断言具体内容）', async () => {
    const answer = await llm?.chat({ user: '用一句话说明什么是代码索引', maxTokens: 300, timeoutMs: SMOKE_TIMEOUT_MS });

    expect(typeof answer).toBe('string');
    expect(answer?.trim().length).toBeGreaterThan(0);
  }, SMOKE_TIMEOUT_MS);
});
