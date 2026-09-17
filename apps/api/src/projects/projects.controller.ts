import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { CreateProjectDto, UpdateProjectDto } from './dto';
import { ProjectsService } from './projects.service';

@Controller('admin/projects')
@Roles('admin')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() list() { return this.projects.list(); }
  @Post() create(@Body() dto: CreateProjectDto) { return this.projects.create(dto); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
  @Patch(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProjectDto) { return this.projects.update(id, dto); }
}
