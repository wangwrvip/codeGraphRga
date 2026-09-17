import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { IsString, MinLength } from 'class-validator';
import type { Request } from 'express';
import { Public } from './public.decorator';
import { AuthService } from './auth.service';

export class LoginDto {
  @IsString() @MinLength(1) username!: string;
  @IsString() @MinLength(1) password!: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request): Promise<{ id: number; username: string; role: string }> {
    const user = await this.auth.verify(dto.username, dto.password);
    req.session.userId = user.id;   // express-session 自动 Set-Cookie 并经 PgSessionStore 落 PG
    return user;
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Req() req: Request): Promise<void> {
    return new Promise((resolve) => req.session.destroy(() => resolve()));
  }

  @Get('me')
  me(@Req() req: Request): Promise<{ id: number; username: string; role: string }> {
    return this.auth.me(req.session!.userId as number);
  }
}
