import { Controller, Get, Param, ParseIntPipe } from '@nestjs/common';
import { ProjectsService } from './projects.service';

/** 登录用户只读（delta spec：用户侧接口对登录用户开放）；触发类操作在 /admin/* */
@Controller('projects')
export class ProjectsReadController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() list() { return this.projects.list(); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
}
