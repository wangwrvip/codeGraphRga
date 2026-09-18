import { describe, expect, it, vi } from 'vitest';
import { loadPlatformConfig, type BatchRev, type PlatformConfig } from '@kb/shared';
import type { LlmChatRequest, LlmClient } from '@kb/llm-client';
import { llmFromConfig, summarizeCommits } from './summary';

/**
 * 摘要层的**唯一**纪律：它是「锦上添花」，任何一步失败都必须退回到原 message，
 * 绝不能让一批通知因为 LLM 抖动（超时/限流/空 content）而发不出去。
 * 因此本文件的重心不在 happy path，而在「降级后与原输入逐字一致」。
 */
const rev = (revision: number, message = `提交 ${revision}`): BatchRev => ({
  revision,
  author: '张三',
  date: '2026-09-18T10:00:00Z',
  message,
});

/** 注入式 LLM 客户端：只实现 chat，其余面（chatStream/health）本层不碰 */
function fakeLlm(impl: (req: LlmChatRequest) => Promise<string>) {
  const chat = vi.fn(impl);
  const llm = {
    chat,
    chatStream: () => {
      throw new Error('摘要层不得走流式');
    },
    health: async () => true,
  } as unknown as LlmClient;
  return { llm, chat };
}

describe('summarizeCommits：逐 revision 摘要，失败一律降级原始 message', () => {
  it('enabled=false → 原样返回，不调 LLM', async () => {
    const revs = [rev(101), rev(102)];
    const { llm, chat } = fakeLlm(async () => '不该被调用');

    const out = await summarizeCommits(revs, { llm, enabled: false });

    expect(chat).not.toHaveBeenCalled();
    expect(out).toBe(revs); // 项目没开摘要时不留任何痕迹（同一数组、无 summary 字段）
  });

  it('llm=null → 原样返回（降级：平台未配 KB_LLM_* 时不得抛错）', async () => {
    const revs = [rev(101)];

    const out = await summarizeCommits(revs, { llm: null, enabled: true });

    expect(out).toBe(revs);
  });

  it('成功 → summary 字段为 LLM 输出（trim 后），且 maxTokens 传入 128', async () => {
    const revs = [rev(101, '修复丢帧：调整抖动缓冲')];
    const { llm, chat } = fakeLlm(async () => '  调整了抖动缓冲以修复丢帧\n');

    const out = await summarizeCommits(revs, { llm, enabled: true });

    expect(out[0].summary).toBe('调整了抖动缓冲以修复丢帧'); // trim 后
    expect(out[0].message).toBe('修复丢帧：调整抖动缓冲'); // 原 message 绝不覆盖
    const req = chat.mock.calls[0][0];
    expect(req.maxTokens).toBe(128); // 128 × 4 = 512 下发（调用方给的是「输出预算」）
    expect(req.user).toBe('修复丢帧：调整抖动缓冲');
    expect(req.system).toBeTruthy(); // 一句话中文摘要的角色提示
    expect(req.system).toContain('摘要');
  });

  it('某个 revision 抛错 → 该条用原 message，其余不受影响，整体不抛错', async () => {
    const revs = [rev(101), rev(102), rev(103)];
    const { llm, chat } = fakeLlm(async (req) => {
      if (req.user === '提交 102') throw new Error('LLM 未产出 content（reasoning 可能占满预算）');
      return `${req.user} 的一句话摘要`;
    });

    const out = await summarizeCommits(revs, { llm, enabled: true });

    expect(out.map((r) => r.summary)).toEqual(['提交 101 的一句话摘要', undefined, '提交 103 的一句话摘要']);
    expect(out[1].message).toBe('提交 102'); // 失败的那条退回原始信息，而不是残缺/空摘要
    expect(out.map((r) => r.revision)).toEqual([101, 102, 103]); // 顺序与条数不变
    expect(chat).toHaveBeenCalledTimes(3); // 一条失败不影响后续
  });

  it('LLM 返回空白（只有空格/换行）→ 同样退回原 message，不写空摘要', async () => {
    const revs = [rev(101)];
    const { llm } = fakeLlm(async () => '   \n  ');

    const out = await summarizeCommits(revs, { llm, enabled: true });

    expect(out[0].summary).toBeUndefined();
    expect(out[0].message).toBe('提交 101');
  });

  it('成功摘要截断到 200 字', async () => {
    const revs = [rev(101)];
    const long = '摘'.repeat(500);
    const { llm } = fakeLlm(async () => long);

    const out = await summarizeCommits(revs, { llm, enabled: true });

    expect(out[0].summary).toHaveLength(200);
    expect(out[0].summary).toBe('摘'.repeat(200));
  });
});

describe('llmFromConfig：平台配置 → 适配层客户端（生产接线；配置不全则降级为 null）', () => {
  /** 基于真实配置改 llm 段：避免手写整个 PlatformConfig（漏字段的实现改动会在这里变红） */
  const cfgWith = (llm: Partial<PlatformConfig['llm']>): PlatformConfig => ({
    ...loadPlatformConfig(process.cwd()),
    llm: { maxTokens: 1024, ...llm },
  });

  it('baseUrl/apiKey/model 齐全 → 得到可用的 LlmClient', () => {
    const llm = llmFromConfig(cfgWith({ baseUrl: 'https://llm.example.com', apiKey: 'sk-x', model: 'deepseek-v4.1-flash' }));

    expect(llm).not.toBeNull();
    expect(typeof llm?.chat).toBe('function');
    expect(typeof llm?.chatStream).toBe('function');
    expect(typeof llm?.health).toBe('function');
  });

  it('缺 baseUrl / apiKey / model 任一 → null（降级为「本进程不做摘要」，不在启动期抛错）', () => {
    expect(llmFromConfig(cfgWith({ apiKey: 'sk-x', model: 'm' }))).toBeNull();
    expect(llmFromConfig(cfgWith({ baseUrl: 'https://llm.example.com', model: 'm' }))).toBeNull();
    expect(llmFromConfig(cfgWith({ baseUrl: 'https://llm.example.com', apiKey: 'sk-x' }))).toBeNull();
    // 空串（容器里 `${VAR:-}` 的产物）必须与「未配置」同判——config 层已归一，这里只钉住判定
    expect(llmFromConfig(cfgWith({ baseUrl: '', apiKey: 'sk-x', model: 'm' }))).toBeNull();
  });
});
