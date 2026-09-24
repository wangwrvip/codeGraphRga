import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { CreateProjectDto, UpdateProjectDto } from './dto';
import { ProjectAccessGuard } from './access.guard';
import { ProjectsService } from './projects.service';

@Controller('admin/projects')
@Roles('admin')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() list() { return this.projects.list(); }
  @Post() create(@Body() dto: CreateProjectDto) { return this.projects.create(dto); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
  /** PATCH 字段分级（project-admin-delegation design §3）：基础设施字段仅 admin（service 原子拒绝），
   *  9 个配置字段对项目管理员开放；actor 与 UsersController.update 同款取自 req.user。 */
  @Patch(':id')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProjectDto, @Req() req: Request) {
    return this.projects.update(id, dto, req.user as SessionUser);
  }
}
