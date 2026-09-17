import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadRepoEnv } from '@kb/shared';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  loadRepoEnv(__dirname);
  await NestFactory.createApplicationContext(AppModule);  // worker 无需监听端口
  console.log('[worker] 应用上下文就绪');
}

void bootstrap();
