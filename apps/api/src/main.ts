import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import session from 'express-session';
import { SESSION_TTL_MS, loadPlatformConfig, loadRepoEnv, logInfo } from '@kb/shared';
import { AppModule } from './app.module';
import { PgSessionStore } from './auth/pg-session.store';
import { DATA_SOURCE } from './bootstrap/data-source.provider';

async function bootstrap(): Promise<void> {
  loadRepoEnv(__dirname);   // 本地 dev 加载仓库根 .env
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  const cfg = loadPlatformConfig(process.cwd());
  const ds = app.get<DataSource>(DATA_SOURCE);
  app.use(
    session({
      name: 'kbsid',
      secret: cfg.sessionSecret as string,
      resave: false,
      saveUninitialized: false,
      rolling: true,                        // 滑动过期
      store: new PgSessionStore(ds),
      cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
    }),
  );
  await app.listen(cfg.apiPort);
  logInfo('api', `已启动 http://127.0.0.1:${cfg.apiPort}`);
}

void bootstrap();
