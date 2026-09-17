import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

@Module({ imports: [DbModule], controllers: [AuthController], providers: [AuthService], exports: [AuthService] })
export class AuthModule {}
