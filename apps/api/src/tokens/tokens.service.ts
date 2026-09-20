import { Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { createPatRow, generatePat, listPatRows, revokePatRow, type PatRowView } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/** POST 201 响应体：token 在这里唯一一次明文回显，之后任何接口都不再出现 */
export interface PatCreatedView { id: number; name: string; prefix: string; token: string; createdAt: string }

/**
 * PAT 自服务（T5）：生成/列表/吊销的业务编排。
 * 逻辑本体在 @kb/kb-core 的 pat.ts（api 与 MCP 进程共用一份），本服务只做组装——
 * 201 响应的 createdAt 用落库后的真实值（createPatRow 按契约只回 id，故补一次按 id 的读取）。
 */
@Injectable()
export class TokensService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async create(userId: number, name: string): Promise<PatCreatedView> {
    const gen = generatePat();
    const { id } = await createPatRow(this.ds, userId, name, gen);
    const created = (await this.ds.query(`SELECT created_at FROM personal_access_tokens WHERE id = $1`, [id]))[0];
    return { id, name, prefix: gen.prefix, token: gen.token, createdAt: new Date(created.created_at).toISOString() };
  }

  list(userId: number): Promise<PatRowView[]> {
    return listPatRows(this.ds, userId);
  }

  /** 非本人/不存在/已吊销一律 false，404 语义由控制器统一转换（不区分原因） */
  revoke(userId: number, id: number): Promise<boolean> {
    return revokePatRow(this.ds, userId, id);
  }
}
