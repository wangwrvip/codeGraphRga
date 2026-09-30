import {
  Controller, Headers, HttpCode, HttpException, HttpStatus, Inject, OnModuleDestroy, Param, ParseIntPipe, Post,
} from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { Redis } from 'ioredis';
import { HOOK_WAKE_KEY_PREFIX, HOOK_WAKE_TTL_SEC, createCredentialCipher, loadPlatformConfig, logWarn } from '@kb/shared';
import { Public } from '../auth/public.decorator';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow, type ProjectRow } from '../common/project-row';
import { safeTokenEqual } from './hook-token';

/** 项目行里 hook token 的密文三列：getProjectRow 走 SELECT p.*，运行时一定在，但 ProjectRow 未声明 */
interface HookTokenColumns {
  hook_token_enc: string | null;
  hook_token_iv: string | null;
  hook_token_tag: string | null;
}

/** 统一 404 出口：同样的状态码 + 同样的消息，既不泄露项目存在性，也不区分「未配置」与「不匹配」 */
function notFound(): HttpException {
  return new HttpException('Not Found', HttpStatus.NOT_FOUND);
}

/**
 * svn post-commit hook 的 webhook 端点——它只是「唤醒信号」：
 * 收到 hook 即写一个 Redis 唤醒键并立刻返回，不触发业务、不碰游标（漏了由轮询兜底、重了由游标去重）。
 *
 * 该端点 @Public()：svn post-commit hook 不带 cookie，全局 SessionsGuard 不会保护它，
 * 因此鉴权完全由本控制器用项目级 hook token 自行完成，且必须定时安全比较。
 * token 以 AES-256-GCM 三元组存储（api 加密 / worker 解密），本端点只解密比对，绝不回显明文或密文。
 */
@Controller('hooks')
export class HooksController implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly masterKey: string | undefined;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {
    const cfg = loadPlatformConfig(process.cwd());
    this.masterKey = cfg.masterKey;
    // fail-fast（同 health.controller 口径）：默认选项会把命令塞进 offline queue 并退避重试，
    // Redis 抽风时要挂住数十秒才 reject；这里不给排队、只试一次，让故障立刻变成明确的 5xx。
    this.redis = new Redis(cfg.redis.port, cfg.redis.host, {
      maxRetriesPerRequest: 1, enableOfflineQueue: false,
    });
    // 无监听者的 'error' 事件会直接抛出并终止进程：Redis 抖动不该打挂 api，这里兜住并告警。
    this.redis.on('error', (e: Error) => logWarn('hooks', `Redis 连接异常：${e.message}`));
  }

  @Post('svn/:projectId')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  async svnHook(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Headers('x-kb-hook-token') token: string | undefined,
  ): Promise<{ ok: true }> {
    // 只归一「项目不存在」这一种失败：getProjectRow 的中文 404 会与「未配置」可区分，需抹平。
    // DB 不可用等其它故障必须原样上抛（→500），否则依赖故障被伪装成「找不到」，掩盖排障线索。
    const row = await getProjectRow(this.ds, projectId).catch((e: unknown) => {
      if (e instanceof HttpException && e.getStatus() === HttpStatus.NOT_FOUND) throw notFound();
      throw e;
    }) as ProjectRow & HookTokenColumns;

    // 未配置 token 的项目不接受匿名 hook（也不泄露项目是否存在）
    if (!row.hook_token_enc || !row.hook_token_iv || !row.hook_token_tag) throw notFound();
    // 主密钥缺失 / 密文损坏 / 换过主密钥：都按 404 处理，不把配置问题暴露给外部调用方
    if (!this.masterKey) throw notFound();
    let expected: string;
    try {
      expected = createCredentialCipher(this.masterKey)
        .decrypt({ enc: row.hook_token_enc, iv: row.hook_token_iv, tag: row.hook_token_tag });
    } catch {
      throw notFound();
    }
    // 空 token 视为未配置：否则任意空头都能命中（safeTokenEqual 只做机械比较，语义判断在这里）
    if (!expected) throw notFound();
    if (!safeTokenEqual(token, expected)) throw notFound();

    await this.redis.set(`${HOOK_WAKE_KEY_PREFIX}${projectId}`, '1', 'EX', HOOK_WAKE_TTL_SEC);
    return { ok: true };
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }
}
