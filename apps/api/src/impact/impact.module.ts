import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { ImpactController } from './impact.controller';
import { ImpactService } from './impact.service';

@Module({ imports: [DbModule], controllers: [ImpactController], providers: [ImpactService] })
export class ImpactModule {}
