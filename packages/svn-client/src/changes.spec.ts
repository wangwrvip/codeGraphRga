import { describe, expect, it } from 'vitest';
import { updateHasChanges } from './changes';

// 索引增量同步的闸门：常规轮先跑 `svn update`，只有它真的改了工作副本才需要 `codegraph sync`。
// 空闲轮（`At revision N.`）占绝大多数，不能白扫全树。
describe('updateHasChanges：svn update 输出 → 工作副本是否有变更', () => {
  it('At revision 且无状态行 → 无变更（空闲轮常态）', () => {
    expect(updateHasChanges("Updating '.':\nAt revision 4160.\n")).toBe(false);
  });

  it('空输出 → 无变更（防御；调用方可能没拿到 stdout）', () => {
    expect(updateHasChanges('')).toBe(false);
  });

  it('Updated to revision → 有变更', () => {
    expect(updateHasChanges("Updating '.':\nU    src/a.c\nUpdated to revision 4161.\n")).toBe(true);
  });

  it('新增 / 删除 / 属性 / 合并 / 冲突状态行都算变更', () => {
    for (const line of ['A    new.c', 'D    old.c', ' G   x.c', ' C   y.c', 'UU   z.c']) {
      expect(updateHasChanges(`Updating '.':\n${line}\nUpdated to revision 4161.\n`)).toBe(true);
    }
  });

  it('以 U / A / R 开头的说明行不得误判为状态行', () => {
    // "Updating"、"At revision"、"Restored" 首字母都在状态字符集里，必须按「首字符后跟空白」
    // 区分状态行，否则空闲轮会被误判为有变更、每轮白跑一次全树 sync。
    expect(updateHasChanges("Updating '.':\nAt revision 4160.\n")).toBe(false);
  });

  it('冲突汇总 / Restored 也算变更（冲突解决会改文件内容）', () => {
    expect(updateHasChanges("Updating '.':\nSummary of conflicts:\n  Text conflicts: 1\n")).toBe(true);
    expect(updateHasChanges("Restored 'a.c'\n")).toBe(true);
  });
});
