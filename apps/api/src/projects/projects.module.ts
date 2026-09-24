import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { UsersModule } from '../users/users.module';
import { AccessController } from './access.controller';
import { AccessService } from './access.service';
import { ProjectsController } from './projects.controller';
import { ProjectsReadController } from './projects.read.controller';
import { ProjectsService } from './projects.service';

@Module({
  imports: [DbModule, UsersModule],   // UsersModule：受限选人（listForPicker）跨模块注入
  controllers: [ProjectsController, ProjectsReadController, AccessController],
  providers: [ProjectsService, AccessService],
})
export class ProjectsModule {}
