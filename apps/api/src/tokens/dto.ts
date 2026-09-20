import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** POST /me/tokens 的请求体：仅名称（非空、≤64）；令牌本体由 kb-core generatePat 生成，不由用户提供 */
export class CreatePatDto {
  @IsString({ message: '名称必须是字符串' })
  @IsNotEmpty({ message: '名称不能为空' })
  @MaxLength(64, { message: '名称不能超过 64 个字符' })
  name!: string;
}
