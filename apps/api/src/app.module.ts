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
import { SyncModule } from './sync/sync.module';
import { SearchModule } from './search/search.module';
import { BrowseModule } from './browse/browse.module';
import { HistoryModule } from './history/history.module';
import { HooksModule } from './hooks/hooks.module';
import { ImpactModule } from './impact/impact.module';
import { NotificationsModule } from './notifications/notifications.module';
import { QaModule } from './qa/qa.module';
import { ReviewsModule } from './reviews/reviews.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { TokensModule } from './tokens/tokens.module';
import { UsersModule } from './users/users.module';
import { CustomizationsModule } from './customizations/customizations.module';
import { CustomizationEntryModule } from './customization-entry/customization-entry.module';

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
  imports: [DbModule, AuthModule, ProductsModule, ProjectsModule, SyncModule, SearchModule, BrowseModule, HistoryModule, HooksModule, ImpactModule, NotificationsModule, QaModule, SubscriptionsModule, ReviewsModule, TokensModule, UsersModule, CustomizationsModule, CustomizationEntryModule],
  providers: [
    BootstrapLifeCycle,
    { provide: APP_GUARD, useClass: SessionsGuard },   // 未登录/停用/删号 401（必须先于 RolesGuard：见下）
    // 顺序不变量：RolesGuard 复用 SessionsGuard 写入的 req.user，不自行查库——
    // 调换顺序会让 RolesGuard 面对空 req.user 而全线 401（防御性失败关闭）。
    { provide: APP_GUARD, useClass: RolesGuard },       // 非 admin 403
  ],
  controllers: [HealthController],
})
export class AppModule {}
