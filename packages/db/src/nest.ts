import { DataSource } from 'typeorm';
import { createDataSource } from './data-source';
import { loadPlatformConfig } from '@kb/shared';

export const DATA_SOURCE = Symbol('DATA_SOURCE');

export const dataSourceProvider = {
  provide: DATA_SOURCE,
  useFactory: async (): Promise<DataSource> => {
    const cfg = loadPlatformConfig(process.cwd());
    return createDataSource(cfg.pg).initialize();
  },
};
