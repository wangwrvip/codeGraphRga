import { Module } from '@nestjs/common';
import { dataSourceProvider } from './data-source.provider';

/** 共享数据源模块：AppModule 与 AuthModule 等子模块都从这里取 DATA_SOURCE */
@Module({ providers: [dataSourceProvider], exports: [dataSourceProvider] })
export class DbModule {}
