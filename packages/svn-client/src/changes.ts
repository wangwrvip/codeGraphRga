/**
 * `svn update` 的输出是否表示工作副本内容发生了变化。
 *
 * 用作索引增量同步（`codegraph sync`）的闸门：空闲轮输出是 `Updating '.':\nAt revision N.`，
 * 有变更时出现 `Updated to revision N.` 与状态行（A/D/U/C/G/E/R，四列状态位）。
 *
 * 注意 "Updating" / "At revision" / "Restored" 的首字母恰好落在状态字符集里，必须按
 * 「状态位 + 空白 + 路径」的形态识别状态行，否则空闲轮会被误判为有变更、每轮白扫全树。
 */
export function updateHasChanges(output: string): boolean {
  if (!output) return false;
  if (/\bUpdated to revision\b/.test(output)) return true;
  // 冲突解决会改文件内容，但可能不伴随 Updated to revision
  if (/^Summary of conflicts:/m.test(output)) return true;
  if (/^Restored\s+'/m.test(output)) return true;
  return output.split('\n').some((line) => /^ ?[ADUCGER][ ADUCGER]{0,3}[ \t]+\S/.test(line));
}
