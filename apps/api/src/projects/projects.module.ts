import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

@Module({ imports: [DbModule], controllers: [ProjectsController], providers: [ProjectsService] })
export class ProjectsModule {}
