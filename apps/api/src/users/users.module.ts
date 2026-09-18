import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

/** 用户检索：管理端选评审人 / 订阅人时的选人面 */
@Module({
  imports: [DbModule],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
