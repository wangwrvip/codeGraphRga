import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { BrowseController } from './browse.controller';
import { BrowseService } from './browse.service';

@Module({ imports: [DbModule], controllers: [BrowseController], providers: [BrowseService] })
export class BrowseModule {}
