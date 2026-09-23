import { Controller, Get, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ProjectAccessGuard } from '../projects/access.guard';
import { BrowseService } from './browse.service';

/** 只读浏览（delta spec：不提供任何编辑/保存/删除入口） */
@Controller('projects')
@UseGuards(ProjectAccessGuard)
export class BrowseController {
  constructor(private readonly browse: BrowseService) {}

  @Get(':id/tree')
  tree(@Param('id', ParseIntPipe) id: number, @Query('path') path = '') {
    return this.browse.tree(id, path);
  }

  @Get(':id/file')
  file(@Param('id', ParseIntPipe) id: number, @Query('path') path?: string) {
    return this.browse.file(id, path ?? '');
  }
}
