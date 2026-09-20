import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { TokensController } from './tokens.controller';
import { TokensService } from './tokens.service';

/** PAT 自服务端点：业务本体在 @kb/kb-core（api 与 MCP 共用），本模块只做 HTTP 编排 */
@Module({ imports: [DbModule], controllers: [TokensController], providers: [TokensService] })
export class TokensModule {}
