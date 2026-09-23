import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ProjectAccessGuard } from '../projects/access.guard';
import { QaConcurrency } from './qa-concurrency';
import { QaService } from './qa.service';
import { QaSessionService } from './qa-session.service';
import { AskQaDto, CreateSessionDto, ListSessionsQueryDto } from './dto';
import { sseEncode } from './sse-encode';
import type { SessionUser } from '../auth/sessions.guard';

/**
 * QA 端点族（全部登录态——全局 SessionsGuard 兜 401，不加 @Public/@Roles）。
 * SSE 端点时序（§5.4/§5.6）：先并发护栏 acquire（429 是 flush 之前的 Nest 正常 JSON 响应）
 * → flush 前归属校验（404 同理）→ SSE 头 → flushHeaders → 逐事件写出 → finally release + end；
 * 流式开始后的异常兜底为一条 error 事件。userId 一律取 req.session.userId，绝不收 body/query。
 */
@Controller()
export class QaController {
  constructor(
    private readonly qaService: QaService,
    private readonly sessionSvc: QaSessionService,
    private readonly concurrency: QaConcurrency,
  ) {}

  @Post('projects/:id/qa')
  // 仅方法级挂项目守卫：类级会把 qa/sessions/:id 的会话 id 误当项目 id（该族拦截在 Task 5）
  @UseGuards(ProjectAccessGuard)
  async ask(
    @Param('id', ParseIntPipe) projectId: number,
    @Body() dto: AskQaDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const userId = req.session.userId as number; // 全局 SessionsGuard 已保证存在
    const release = this.concurrency.acquire(userId); // 超限抛 429：必须发生在 flush 之前
    let streamStarted = false;
    try {
      await this.sessionSvc.assertSessionOwned(userId, dto.sessionId, projectId); // 非本人 → 404，同样在 flush 之前
      streamStarted = true;
      res.status(200); // Nest 对 POST 默认 201 且先于 flush 生效——SSE 端点显式钉住 200
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Accel-Buffering', 'no'); // 防 nginx 代理缓冲（§7 不加限流区）
      res.flushHeaders();
      await this.qaService.answer(projectId, dto.sessionId, dto.question, (e) => res.write(sseEncode(e)));
    } catch (e) {
      if (!streamStarted) throw e; // flush 前异常交回 Nest 走正常 JSON
      res.write(sseEncode({ event: 'error', data: { message: '问答处理失败，请稍后重试' } }));
    } finally {
      release();
      if (streamStarted) res.end();
    }
  }

  @Get('qa/sessions')
  list(@Req() req: Request, @Query() query: ListSessionsQueryDto) {
    return this.sessionSvc.list(req.session.userId as number, query.projectId, req.user as SessionUser);
  }

  @Post('qa/sessions')
  create(@Req() req: Request, @Body() dto: CreateSessionDto) {
    return this.sessionSvc.create(req.session.userId as number, dto.projectId, req.user as SessionUser);
  }

  @Get('qa/sessions/:id')
  detail(@Req() req: Request, @Param('id', ParseIntPipe) sessionId: number) {
    return this.sessionSvc.getWithMessages(req.session.userId as number, sessionId, req.user as SessionUser);
  }

  @Delete('qa/sessions/:id')
  @HttpCode(204)
  async remove(@Req() req: Request, @Param('id', ParseIntPipe) sessionId: number): Promise<void> {
    await this.sessionSvc.remove(req.session.userId as number, sessionId, req.user as SessionUser);
  }
}
