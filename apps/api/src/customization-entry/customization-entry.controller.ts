import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { CustomizationEntryService, type EntryModelOption, type MyCustomizationView } from './customization-entry.service';
import { CreateEntryCustomizationDto, UpdateEntryCustomizationDto } from './dto';

/** 顶层 /customizations 端点族（customization-entry）：不挂 admin/projects、无 ProjectAccessGuard。
 *  类级 @Roles('admin','customizer')——admin 可代用，普通 user 403（delta spec「准入口径」）。 */
@Controller('customizations')
@Roles('admin', 'customizer')
export class CustomizationEntryController {
  constructor(private readonly svc: CustomizationEntryService) {}

  @Get('models')
  listModels(): Promise<EntryModelOption[]> {
    return this.svc.listModels();
  }

  @Post()
  create(@Body() dto: CreateEntryCustomizationDto, @Req() req: Request): Promise<MyCustomizationView> {
    return this.svc.create(dto, req.user as SessionUser);
  }

  @Get('mine')
  mine(@Req() req: Request): Promise<MyCustomizationView[]> {
    return this.svc.mine(req.user as SessionUser);
  }

  @Put(':cid')
  updateOwn(
    @Param('cid', ParseIntPipe) cid: number,
    @Body() dto: UpdateEntryCustomizationDto,
    @Req() req: Request,
  ): Promise<MyCustomizationView> {
    return this.svc.updateOwn(cid, dto, req.user as SessionUser);
  }
}
