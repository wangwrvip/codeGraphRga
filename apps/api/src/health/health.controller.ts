import { Controller, Get, Inject } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { Redis } from 'ioredis';
import { loadPlatformConfig, type PlatformConfig } from '@kb/shared';
import { Public } from '../auth/public.decorator';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

async function pingRedis(cfg: PlatformConfig['redis']): Promise<string> {
  const r = new Redis(cfg.port, cfg.host, { lazyConnect: true, retryStrategy: () => null, maxRetriesPerRequest: 1 });
  try { await r.connect(); await r.ping(); return 'up'; } catch { return 'down'; } finally { r.disconnect(); }
}

@Controller('health')
export class HealthController {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  @Public()
  @Get()
  async health(): Promise<{ status: string; pg: string; redis: string }> {
    const pg = await this.ds.query('SELECT 1').then(() => 'up', () => 'down');
    const cfg = loadPlatformConfig(process.cwd());
    const redis = await pingRedis(cfg.redis);
    return { status: pg === 'up' ? 'ok' : 'degraded', pg, redis };
  }
}
