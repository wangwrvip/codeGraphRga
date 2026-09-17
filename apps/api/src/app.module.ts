import { Inject, Injectable, Module, OnApplicationBootstrap } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig } from '@kb/shared';
import { assertMasterKeyUsable } from '@kb/shared';
import { DATA_SOURCE, dataSourceProvider } from './bootstrap/data-source.provider';
import { runSeed } from './bootstrap/seed';
import { HealthController } from './health/health.controller';
// T7 接入：{ provide: APP_GUARD, useClass: SessionsGuard }, { provide: APP_GUARD, useClass: RolesGuard }

@Injectable()
export class BootstrapLifeCycle implements OnApplicationBootstrap {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}
  async onApplicationBootstrap(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    if (!cfg.sessionSecret) throw new Error('[启动失败] 未配置 KB_SESSION_SECRET（cookie 签名密钥）');
    await assertMasterKeyUsable(this.ds, cfg.masterKey);
    await runSeed(this.ds, cfg);
  }
}

@Module({
  providers: [dataSourceProvider, BootstrapLifeCycle],
  controllers: [HealthController],
})
export class AppModule {}
