import { Controller, Get } from '@nestjs/common';
import { resolveDocExtWhitelist } from '@kb/shared';

/**
 * 上传后缀白名单的运行时下发（2026-10-29 可配置化）：`GET /customizations/doc-accept`。
 * 仅登录可达（无 @Roles → RolesGuard 无元数据放行；SessionsGuard 兜 401）——上传件的
 * 两张面（台账/录入员）所有角色都要用，挂任何一面都会挡另一面。
 * web 侧上传组件按此渲染 accept 与预检，替代编译期常量；未配置 KB_DOC_EXT_WHITELIST 时
 * 返回内置默认（与 api 校验同源：两端都读同一环境变量，不存在下发与校验漂移）。
 */
@Controller('customizations')
export class DocAcceptController {
  @Get('doc-accept')
  getAccept(): { exts: readonly string[]; accept: string } {
    const exts = resolveDocExtWhitelist(process.env.KB_DOC_EXT_WHITELIST);
    return { exts, accept: exts.map((e) => `.${e}`).join(',') };
  }
}
