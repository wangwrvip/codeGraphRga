import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { loadPlatformConfig, loadRepoEnv } from '@kb/shared';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  loadRepoEnv(__dirname);   // 本地 dev 加载仓库根 .env
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  const cfg = loadPlatformConfig(process.cwd());
  await app.listen(cfg.apiPort);
  console.log(`[api] 已启动 http://127.0.0.1:${cfg.apiPort}`);
}

void bootstrap();
