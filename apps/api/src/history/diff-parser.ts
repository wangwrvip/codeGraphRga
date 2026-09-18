/** 解析器已搬到 @kb/shared（worker 的影响面计算与 api 的 diff 渲染必须共用同一份实现）：
 *  本文件只做纯 re-export，零行为变化——既有用例 apps/api/src/history/diff-parser.spec.ts 是这条的证据。 */
export { parseUnifiedDiff, type DiffFile, type DiffHunk, type DiffLine } from '@kb/shared';
