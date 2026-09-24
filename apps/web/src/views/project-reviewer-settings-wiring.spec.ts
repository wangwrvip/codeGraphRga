// apps/web/src/views/project-reviewer-settings-wiring.spec.ts（新建；仓内 wiring 范式：readFileSync + 正则）
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(__dirname, 'ProjectDetailView.vue'), 'utf8');
const api = readFileSync(resolve(__dirname, '../api.ts'), 'utf8');

describe('项目详情评审人设置卡片 wiring（multi-reviewer-consensus）', () => {
  it('卡片 canManage 门控 + 标题', () => {
    expect(src).toMatch(/v-if="canManage" class="ai-settings"/);
    expect(src).toMatch(/评审人设置/);
  });
  it('名单保存走 updateProjectDefaultReviewers（api 导出存在且被调用）', () => {
    expect(api).toMatch(/export function updateProjectDefaultReviewers\(projectId: number, defaultReviewerIds: number\[\]\)/);
    expect(src).toMatch(/updateProjectDefaultReviewers\(Number\(id\)/);
  });
  it('路由读写走 getReviewRoutes/putReviewRoutes（api 导出存在且被调用）', () => {
    expect(api).toMatch(/export function getReviewRoutes\(/);
    expect(api).toMatch(/export function putReviewRoutes\(/);
    expect(src).toMatch(/getReviewRoutes\(Number\(id\)\)/);
    expect(src).toMatch(/putReviewRoutes\(Number\(id\)/);
  });
  it('选人复用受限搜索 searchAccessUsers', () => {
    expect(src).toMatch(/searchAccessUsers/);
  });
  it('服务端中文错误经 response.data.message 回显', () => {
    expect(src).toMatch(/response\?\.data\?\.message/);
  });
  it('loadRoutes 不写 reviewerBase（假脏守卫：reviewerBase 兼任保存名单 dirty 基准，路由成员并入会进页即假脏）', () => {
    const fn = src.match(/async function loadRoutes[\s\S]*?\n}/)?.[0];
    expect(fn).toBeDefined();
    expect(fn).not.toContain('reviewerBase');
  });
});
