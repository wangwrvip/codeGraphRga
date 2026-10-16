import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 列表/详情页「停用」接线（project-disable）：
 *   .vue 不做渲染单测（vue-tsc 是模板类型唯一防线），接线纪律由本文件把守
 *   （理由与先例见 project-entry-wiring.spec.ts 文件头）。
 */
// 本文件（及同族 project-entry-wiring.spec.ts）含 4 处「文件级计数」断言：
// expandedDisabled=5、:disabled="!!p.disabledAt"=2、v-if="isAdmin"=1、v-if="canManage"=5。
// 判别力强但脆弱：无关地给列表页/详情页增删同类 token 会假红，届时按语义核对，不要放宽断言。
describe('项目列表：维护状态列与已停用折叠', () => {
  const listSrc = readFileSync(join(__dirname, 'ProjectListView.vue'), 'utf8');

  it('存在「维护状态」列，用 el-tag 标已停用，且不复用 StatusBadge（同步状态是正交维度）', () => {
    expect(listSrc).toContain('label="维护状态"');
    expect(listSrc).toContain('已停用');
    expect(listSrc).toMatch(/<el-tag v-if="row\.disabledAt" type="info" size="small">已停用<\/el-tag>/);
    expect(listSrc).not.toMatch(/<StatusBadge :status="row\.disabledAt"/);
  });

  it('折叠切换按钮文案带数字（否则会被读成「项目被删」）', () => {
    expect(listSrc).toContain('已停用（{{ g.disabled.length }}）');
  });

  it('停用行的同步按钮被条件收窄（后端 409 兜底）', () => {
    expect(listSrc).toContain("v-if=\"!row.disabledAt\"");
    expect(listSrc).toContain("trigger(row, 'sync')");
  });

  it('默认折叠：初始展开集为空 + rowsOf 的折叠分支 + 表格确实走 rowsOf（三者缺一，语义可被静默改掉）', () => {
    expect(listSrc).toContain('const expandedDisabled = ref<Set<string>>(new Set());');
    expect(listSrc).toContain('return expandedDisabled.value.has(g.product.slug) ? [...g.active, ...g.disabled] : [...g.active];');
    expect(listSrc).toContain(':data="rowsOf(g)"');
  });

  it('展开可逆：组头按钮真的接上 toggleDisabled', () => {
    expect(listSrc).toContain('@click="toggleDisabled(g.product.slug)"');
    expect(listSrc).toContain('<el-button v-if="g.disabled.length" text size="small" @click="toggleDisabled(g.product.slug)">');
    expect(listSrc).toContain("expandedDisabled.has(g.product.slug) ? '收起' : '展开'");
  });

  it('空态判据按项目数（R26 修正独立于折叠，构建门区分不了两种写法）', () => {
    expect(listSrc).toContain('v-if="!projects.length"');
  });

  it('封死「默认展开」的唯一逃逸路径：在别处给 expandedDisabled 播种', () => {
    expect((listSrc.match(/expandedDisabled/g) ?? []).length).toBe(5);
  });
});

describe('项目详情：停用段受 isAdmin 门控、横幅对全员可见', () => {
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');
  const apiSrc = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');

  it('维护状态段门控 isAdmin（项目管理员停用会被后端 403 ⇒ UI 提前隐藏）', () => {
    expect(detailSrc).toMatch(/<div v-if="isAdmin" class="ai-settings">\s*<div class="ai-settings-title">维护状态<\/div>/);
  });

  it('停用横幅对可读者全员渲染（不依赖 canManage）', () => {
    expect(detailSrc).toMatch(/<el-alert\s+v-if="p\.disabledAt"/);
    expect(detailSrc).toContain('已停止轮询与同步');
  });

  it('停用时同步/重建索引按钮置灰', () => {
    // R59：单条 toContain 命中一处即为真（R53 同款恒真）⇒ 察觉不到两处 :disabled 删其一，故改计数断言
    expect(detailSrc.match(/:disabled="!!p\.disabledAt"/g)?.length).toBe(2);
  });

  it('停用/恢复各自传对布尔（互换布尔是本 change 最隐蔽的静默缺陷，vue-tsc 无判别力）', () => {
    expect(detailSrc).toContain('@click="disableProject"');
    expect(detailSrc).toContain('@click="restoreProject"');
    expect(detailSrc).toContain('setProjectDisabled(Number(id), true, reason || undefined)');
    expect(detailSrc).toContain('setProjectDisabled(Number(id), false)');
  });

  it('停用原因只在「停用且非空」时进请求体（恢复不带原因，避免审计噪声）', () => {
    expect(apiSrc).toContain('...(disabled && reason ? { disabledReason: reason } : {})');
  });
});
