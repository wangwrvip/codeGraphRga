import { Module } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig } from '@kb/shared';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { Retrieval, spawnCliRunner } from '@kb/kb-core';
import { createLlmClient } from '@kb/llm-client';
import { DbModule } from '../bootstrap/db.module';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { QaController } from './qa.controller';
import { QaService, QA_ANSWER_DEPS } from './qa.service';
import { QaSessionService } from './qa-session.service';
import { QaConcurrency } from './qa-concurrency';

/**
 * QA 模块。providers 照 search.module 模式；关键红线：检索核的池（项目级信号量）是
 * Retrieval 实例字段，这里以**模块单例 provider** 注入 QaService——与 search 模块同一
 * 单例形态，绝不在调用点 new 第二份。LLM 三元组（baseUrl/apiKey/model）不齐 → null，
 * 编排侧直接走二级降级（判门走 cfg 对象，不裸读 env）。
 */
@Module({
  imports: [DbModule],
  controllers: [QaController],
  providers: [
    QaSessionService,
    QaService,
    CodegraphQueryClient,
    {
      provide: Retrieval,
      useFactory: (cg: CodegraphQueryClient) => new Retrieval(cg),
      inject: [CodegraphQueryClient],
    },
    {
      provide: QaConcurrency,
      useFactory: () => new QaConcurrency(loadPlatformConfig(process.cwd()).qa.maxConcurrent),
    },
    {
      provide: QA_ANSWER_DEPS,
      useFactory: (ds: DataSource, retrieval: Retrieval) => {
        const cfg = loadPlatformConfig(process.cwd());
        const llm = cfg.llm.baseUrl && cfg.llm.apiKey && cfg.llm.model
          ? createLlmClient({ baseUrl: cfg.llm.baseUrl, apiKey: cfg.llm.apiKey, model: cfg.llm.model, maxTokens: cfg.llm.maxTokens })
          : null;
        return { ds, retrieval, cfg, llm, run: spawnCliRunner() };
      },
      inject: [DATA_SOURCE, Retrieval],
    },
  ],
})
export class QaModule {}
