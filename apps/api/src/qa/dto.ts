import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** POST /projects/:id/qa 请求体：会话 id + 问题（1..2000 字符）；userId 一律来自 session，绝不收 body */
export class AskQaDto {
  @IsInt({ message: 'sessionId 必须是整数' })
  @Type(() => Number)
  sessionId!: number;

  @IsString({ message: 'question 必须是字符串' })
  @MinLength(1, { message: 'question 不能为空' })
  @MaxLength(2000, { message: 'question 不能超过 2000 个字符' })
  question!: string;
}

/** POST /qa/sessions 请求体：仅项目 id */
export class CreateSessionDto {
  @IsInt({ message: 'projectId 必须是整数' })
  @Type(() => Number)
  projectId!: number;
}

/** GET /qa/sessions 查询串：projectId 可选（缺省列本人全部会话） */
export class ListSessionsQueryDto {
  @IsOptional()
  @IsInt({ message: 'projectId 必须是整数' })
  @Type(() => Number)
  projectId?: number;
}
