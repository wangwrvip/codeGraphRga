import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { SLUG_PATTERN } from '@kb/shared';

export class SvnCredentialsDto {
  @IsOptional() @IsString() @MaxLength(128) username?: string;
  @IsOptional() @IsString() @MaxLength(256) password?: string;
  @IsOptional() @IsString() certPem?: string;   // 格式/大小校验在 service（@Contains('BEGIN') 报错信息不友好）
}

export class CreateProjectDto {
  @Matches(SLUG_PATTERN, { message: 'productSlug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  productSlug!: string;
  @Matches(SLUG_PATTERN, { message: 'slug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  slug!: string;
  @IsString() @MinLength(1) @MaxLength(128) name!: string;
  @Matches(/^https?:\/\//, { message: 'svnUrl 必须是 http(s) 地址' })
  @MaxLength(512) svnUrl!: string;
  @IsOptional() credentials?: SvnCredentialsDto;   // 留空 = 匿名只读
}

export class UpdateProjectDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) name?: string;
  @IsOptional() @Matches(/^https?:\/\//, { message: 'svnUrl 必须是 http(s) 地址' }) @MaxLength(512) svnUrl?: string;
  /** 补填/更换凭据传对象；清除凭据传 null（回匿名） */
  @IsOptional() credentials?: SvnCredentialsDto | null;
}
