import { Controller, Get, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ProjectAccessGuard } from '../projects/access.guard';
import { clampInt } from './clamp';
import { SearchService } from './search.service';

/** 登录用户只读（全局 SessionsGuard）；不带 @Roles → 登录即可用。
 *  注意：注入属性不得与控制器方法同名（参数属性会在实例上覆盖原型方法）。 */
@Controller('projects')
@UseGuards(ProjectAccessGuard)
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get(':id/search')
  search(
    @Param('id', ParseIntPipe) id: number,
    @Query('q') q = '',
    @Query('mode') mode?: string,
    @Query('limit') limit?: string,
  ) {
    // mode 原样透传，白名单校验在 service（非法 → 400），控制器不做静默纠正
    return this.searchService.search(id, q, (mode ?? 'symbol') as 'symbol' | 'full', clampInt(limit, 20, 1, 50));
  }

  @Get(':id/symbols/:name/callers')
  callers(@Param('id', ParseIntPipe) id: number, @Param('name') name: string, @Query('limit') limit?: string) {
    return this.searchService.refs(id, name, 'callers', clampInt(limit, 20, 1, 50));
  }

  @Get(':id/symbols/:name/callees')
  callees(@Param('id', ParseIntPipe) id: number, @Param('name') name: string, @Query('limit') limit?: string) {
    return this.searchService.refs(id, name, 'callees', clampInt(limit, 20, 1, 50));
  }
}
