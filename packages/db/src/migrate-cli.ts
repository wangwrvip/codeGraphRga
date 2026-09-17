import 'reflect-metadata';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { DataSource } from 'typeorm';
import { entities } from './entities';
import { migrations } from './data-source';

// CLI 从 packages/db 运行：根 .env 在 ../../.env
config({ path: resolve(__dirname, '../../../.env') });

export default new DataSource({
  type: 'postgres',
  host: process.env.KB_PG_HOST ?? '127.0.0.1',
  port: Number(process.env.KB_PG_PORT ?? 5432),
  username: process.env.KB_PG_USER ?? 'kb',
  password: process.env.KB_PG_PASSWORD ?? 'kb_dev_password',
  database: process.env.KB_PG_DB ?? 'kb',
  entities,
  migrations,
});
