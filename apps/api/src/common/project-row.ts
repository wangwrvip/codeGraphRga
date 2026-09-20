import { HttpException, HttpStatus } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { getProjectRowCore, ProjectNotFoundError, type ProjectRow } from '@kb/kb-core';

export { getProjectRowCore, workdirOf } from '@kb/kb-core';
export type { ProjectRow } from '@kb/kb-core';

/** api 边界薄壳：getProjectRowCore 的中性 ProjectNotFoundError 在此映射为
 *  HttpException('项目不存在', 404)——既有调用点（search/browse/history/hooks/impact）零改动、行为不变。 */
export async function getProjectRow(ds: DataSource, id: number): Promise<ProjectRow> {
  try {
    return await getProjectRowCore(ds, id);
  } catch (e) {
    if (e instanceof ProjectNotFoundError) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    throw e;
  }
}
