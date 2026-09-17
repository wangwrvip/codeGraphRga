import { APP_GUARD } from '@nestjs/core';
import { Inject, Injectable, Module, OnApplicationBootstrap } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { assertMasterKeyUsable, loadPlatformConfig } from '@kb/shared';
import { AuthModule } from './auth/auth.module';
import { RolesGuard } from './auth/roles.guard';
import { SessionsGuard } from './auth/sessions.guard';
import { DATA_SOURCE } from './bootstrap/data-source.provider';
import { DbModule } from './bootstrap/db.module';
import { runSeed } from './bootstrap/seed';
import { HealthController } from './health/health.controller';
import { ProductsModule } from './products/products.module';
import { ProjectsModule } from './projects/projects.module';
import { SyncQueueService } from './queue/sync-queue.service';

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
  imports: [DbModule, AuthModule, ProductsModule, ProjectsModule],
  providers: [
    BootstrapLifeCycle,
    SyncQueueService,
    { provide: APP_GUARD, useClass: SessionsGuard },   // 未登录 401
    { provide: APP_GUARD, useClass: RolesGuard },       // 非 admin 403
  ],
  controllers: [HealthController],
})
export class AppModule {}
