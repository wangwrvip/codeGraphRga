import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

/**
 * DTO 只做**形状闸**（数组性、条数上限、基础类型），字段级校验与归一全部在 service 收口：
 * - 错误中文直显管理端；
 * - 导入 rows 的逐行校验若用 class-validator 嵌套，失败是整请求 400 且 message 难以逐行映射，
 *   与「逐行结果报告」契约冲突 ⇒ rows 保持 unknown[]。
 * 全局 ValidationPipe({whitelist,transform}) 会剥掉未知字段。
 */
export class CreateCustomizationDto {
  /** 三元组三项必填（号/型号/日期）；号可改但不可空（PUT 复用本类）。中文 message：错误直显管理端 */
  @IsString({ message: '定制号必须是字符串' }) @MinLength(1, { message: '定制号不能为空' }) @MaxLength(64, { message: '定制号长度不能超过 64 字符' }) customId!: string;
  @IsArray({ message: '型号必须是数组' }) @ArrayMaxSize(20, { message: '型号最多 20 项' }) @IsString({ each: true, message: '型号每项必须是字符串' }) models!: string[];
  @IsString({ message: '定制日期必须是字符串' }) customDate!: string;

  @IsOptional() @IsString({ message: '摘要必须是字符串' }) @MaxLength(2000, { message: '摘要长度不能超过 2000 字符' }) summary?: string;
  @IsOptional() @IsString({ message: '类别必须是字符串' }) @MaxLength(64, { message: '类别长度不能超过 64 字符' }) category?: string;
  @IsOptional() @IsString({ message: '客户名必须是字符串' }) @MaxLength(128, { message: '客户名长度不能超过 128 字符' }) customer?: string;
  /** 中文词或 enum 值都收，映射在 service（normalizeStatus） */
  @IsOptional() @IsString({ message: '状态必须是字符串' }) status?: string;
  @IsOptional() @IsString({ message: '研发确认人必须是字符串' }) @MaxLength(64, { message: '研发确认人长度不能超过 64 字符' }) releaseConfirmBy?: string;
  @IsOptional() @IsString({ message: '测试发布人必须是字符串' }) @MaxLength(64, { message: '测试发布人长度不能超过 64 字符' }) releasePublishBy?: string;
  @IsOptional() @IsString({ message: '固件版本必须是字符串' }) @MaxLength(128, { message: '固件版本长度不能超过 128 字符' }) releaseFirmware?: string;
  @IsOptional() @IsString({ message: '发布日期必须是字符串' }) releaseDate?: string | null;
  /** 记录性展示：{ref,note}[]；逐条校验在 service（normalizeDocLinks） */
  @IsOptional() @IsArray({ message: '文档关联必须是数组' }) @ArrayMaxSize(50, { message: '文档关联最多 50 条' }) docLinks?: unknown[];
}

export class UpdateCustomizationDto extends CreateCustomizationDto {}

export class AddRevisionDto {
  @IsInt() @Min(1) revision!: number;
}

export class ImportCustomizationsDto {
  @IsArray() @ArrayMaxSize(500, { message: '单次导入最多 500 行' }) rows!: unknown[];
}
