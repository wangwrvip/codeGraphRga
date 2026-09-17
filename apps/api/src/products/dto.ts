import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { SLUG_PATTERN } from '@kb/shared';

export class CreateProductDto {
  @Matches(SLUG_PATTERN, { message: 'slug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  slug!: string;
  @IsString() @MinLength(1) @MaxLength(128) name!: string;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) name?: string;
  @IsOptional() @IsIn(['active', 'disabled']) status?: 'active' | 'disabled';
}
