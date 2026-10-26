import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

/** 录入面 DTO：型号是**单个字符串**（录入员认知里没有"项目"，型号经登记解析到项目）；
 *  其余字段与 CreateCustomizationDto 同名同规则，字段级校验与归一全部在台账 service 收口（design 决策 4）。 */
export class CreateEntryCustomizationDto {
  @IsString({ message: '定制号必须是字符串' }) @MinLength(1, { message: '定制号不能为空' }) @MaxLength(64) customId!: string;
  @IsString({ message: '型号必须是字符串' }) @MinLength(1, { message: '型号不能为空' }) @MaxLength(64, { message: '型号长度不能超过 64 字符' }) model!: string;
  @IsString({ message: '定制日期必须是字符串' }) customDate!: string;
  /** 同名型号登记在多个项目时必填（消歧） */
  @IsOptional() @IsInt() @Min(1) projectId?: number;

  @IsOptional() @IsString() @MaxLength(2000) summary?: string;
  @IsOptional() @IsString() @MaxLength(64) category?: string;
  @IsOptional() @IsString() @MaxLength(128) customer?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() @MaxLength(64) releaseConfirmBy?: string;
  @IsOptional() @IsString() @MaxLength(64) releasePublishBy?: string;
  @IsOptional() @IsString() @MaxLength(128) releaseFirmware?: string;
  @IsOptional() @IsString() releaseDate?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(50) docLinks?: unknown[];
}

export class UpdateEntryCustomizationDto extends CreateEntryCustomizationDto {}
