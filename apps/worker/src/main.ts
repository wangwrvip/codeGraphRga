import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadRepoEnv, logInfo } from '@kb/shared';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  loadRepoEnv(__dirname);
  await NestFactory.createApplicationContext(AppModule);  // worker 无需监听端口
  logInfo('worker', '应用上下文就绪');
}

void bootstrap();
