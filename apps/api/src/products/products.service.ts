import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { isValidSlug, type ProductViewDto } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

@Injectable()
export class ProductsService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async list(): Promise<ProductViewDto[]> {
    return this.ds.query('SELECT id, slug, name, status FROM products ORDER BY id');
  }

  async create(dto: { slug: string; name: string }): Promise<ProductViewDto> {
    if (!isValidSlug(dto.slug)) throw new BadRequestException('slug 不符合 kebab-case 规范');
    try {
      await this.ds.query('INSERT INTO products (slug, name) VALUES ($1,$2)', [dto.slug, dto.name]);
    } catch (e) {
      if (String((e as Error).message).includes('duplicate key')) {
        throw new HttpException('slug 已存在', HttpStatus.CONFLICT);
      }
      throw e;
    }
    return (await this.ds.query('SELECT id, slug, name, status FROM products WHERE slug=$1', [dto.slug]))[0];
  }

  async update(id: number, dto: { name?: string; status?: 'active' | 'disabled' }): Promise<ProductViewDto> {
    const patch: string[] = [];
    const params: unknown[] = [];
    if (dto.name !== undefined) { params.push(dto.name); patch.push(`name=$${params.length}`); }
    if (dto.status !== undefined) { params.push(dto.status); patch.push(`status=$${params.length}`); }
    if (patch.length) {
      params.push(id);
      const r = await this.ds.query(`UPDATE products SET ${patch.join(', ')} WHERE id=$${params.length} RETURNING id, slug, name, status`, params);
      if (!r[0]) throw new HttpException('产品不存在', HttpStatus.NOT_FOUND);
      return r[0];
    }
    return (await this.ds.query('SELECT id, slug, name, status FROM products WHERE id=$1', [id]))[0];
  }
}
