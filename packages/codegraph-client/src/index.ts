import { CliCodegraphClient } from './cli-client';

export * from './types';
export { CliCodegraphClient } from './cli-client';

/** npm 库（@colbymchenry/codegraph）API 尚未逐项确认前，默认返回 CLI 实现（change 1 实测命令）。
 *  库 API 确认后在此返回库实现；worker 不启用 watch，避免与 CLI daemon 写冲突（设计第 8 节）。 */
export function createCodegraphClient(): import('./types').CodegraphClient {
  return new CliCodegraphClient();
}
export * from './query-client';
