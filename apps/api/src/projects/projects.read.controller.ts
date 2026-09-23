import { Controller, Get, Param, ParseIntPipe, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ProjectAccessGuard } from './access.guard';
import { ProjectsService } from './projects.service';
import type { SessionUser } from '../auth/sessions.guard';

/** 登录用户只读（delta spec：用户侧接口对登录用户开放）；触发类操作在 /admin/* */
@Controller('projects')
@UseGuards(ProjectAccessGuard)
export class ProjectsReadController {
  constructor(private readonly projects: ProjectsService) {}
  /** group-project-access：按请求者过滤（admin 全量；user 仅名单命中项目） */
  @Get() list(@Req() req: Request) { return this.projects.list(req.user as SessionUser); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
}
