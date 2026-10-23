import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { ProjectAccessGuard } from '../projects/access.guard';
import { CustomizationsService, type ImportOutcome, type CustomizationView } from './customizations.service';
import { AddRevisionDto, CreateCustomizationDto, ImportCustomizationsDto, UpdateCustomizationDto } from './dto';

/**
 * 定制台账（平台侧可写）。挂 `admin/projects`，类级 `@Roles('admin')` 兜底；
 * 全部方法对名单内项目管理员开放（方法级 `@Roles('admin','user')` + `ProjectAccessGuard`，
 * 名单外 404 同形「项目不存在」，未登录 401 由全局 SessionsGuard 兜）——同 review-routes 口径。
 * 读（GET）不闸停用；其余写方法在 service 内 assertWritable（409「项目已停用…」）。
 * `import` 路由声明在 `:cid` 路由之前（静态段优先的显式保险）。
 */
@Controller('admin/projects')
@Roles('admin')
export class CustomizationsController {
  constructor(private readonly svc: CustomizationsService) {}

  @Get(':id/customizations')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  list(@Param('id', ParseIntPipe) id: number): Promise<CustomizationView[]> {
    return this.svc.list(id);
  }

  @Post(':id/customizations')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  create(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateCustomizationDto, @Req() req: Request): Promise<CustomizationView> {
    return this.svc.create(id, dto, req.user as SessionUser);
  }

  /** CSV 行导入（只新增跳过，逐行结果报告） */
  @Post(':id/customizations/import')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  importRows(@Param('id', ParseIntPipe) id: number, @Body() dto: ImportCustomizationsDto, @Req() req: Request): Promise<ImportOutcome> {
    return this.svc.importRows(id, dto.rows, req.user as SessionUser);
  }

  @Put(':id/customizations/:cid')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Body() dto: UpdateCustomizationDto,
    @Req() req: Request,
  ): Promise<CustomizationView> {
    return this.svc.update(id, cid, dto, req.user as SessionUser);
  }

  @Delete(':id/customizations/:cid')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id', ParseIntPipe) id: number, @Param('cid', ParseIntPipe) cid: number, @Req() req: Request): Promise<void> {
    return this.svc.remove(id, cid, req.user as SessionUser);
  }

  @Post(':id/customizations/:cid/revisions')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  addRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Body() dto: AddRevisionDto,
    @Req() req: Request,
  ): Promise<CustomizationView> {
    return this.svc.addRevision(id, cid, dto.revision, req.user as SessionUser);
  }

  @Delete(':id/customizations/:cid/revisions/:rev')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  removeRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Param('rev', ParseIntPipe) rev: number,
    @Req() req: Request,
  ): Promise<CustomizationView> {
    return this.svc.removeRevision(id, cid, rev, req.user as SessionUser);
  }
}
