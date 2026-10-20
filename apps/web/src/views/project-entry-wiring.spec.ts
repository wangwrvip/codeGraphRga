import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 普通用户项目入口接线（web-project-entry-404）：
 *   ① 项目列表「详情」「同步」按钮对全员开放（导入保持 admin-only）——此前整列 v-if="isAdmin"
 *      收窄，授权用户看得到项目行却点不进详情页（project-admin-delegation：用户行=名单内项目）；
 *   ② 直连越权/不存在项目的 4 类 URL 呈现统一「项目不存在」空态（ProjectNotFound），
 *      文案与 REST 守卫 404 同形——不在前端区分「真不存在」与「无权访问」（防枚举）。
 * 本仓 .vue 不做渲染单测（vue-tsc 是模板类型唯一防线），接线纪律由本文件把守
 * （理由与先例见 review-detail-wiring.spec.ts / project-browse-wiring.spec.ts 文件头）。
 */
describe('项目列表详情入口（全员）', () => {
  const listSrc = readFileSync(join(__dirname, 'ProjectListView.vue'), 'utf8');

  it('「操作」列对全员渲染（不再是整列 v-if="isAdmin"——详情是只读页，授权用户可进）', () => {
    expect(listSrc).not.toMatch(/<el-table-column v-if="isAdmin" label="操作"/);
    expect(listSrc).toMatch(/<el-table-column label="操作" width="220">/);
  });

  it('导入保持 admin-only；同步对全员渲染（停用行由 v-if 收窄，后端 409 兜底）', () => {
    expect(listSrc).toMatch(/<el-button v-if="isAdmin" size="small" @click="trigger\(row, 'import'\)">导入<\/el-button>/);
    expect(listSrc).toContain("trigger(row, 'sync')");
    expect(listSrc).toContain('v-if="!row.disabledAt"');
    expect(listSrc).not.toMatch(/<template v-if="isAdmin">/);   // 保留：不回到整组包裹
  });

  it('「详情」按钮在 admin 门控之外（无条件渲染，跳 /projects/:id）', () => {
    // 整组 <template v-if="isAdmin"> 已不存在（上一用例钉住）；此处钉详情按钮 tag 本身不带 v-if
    expect(listSrc).toMatch(/<el-button size="small" text type="primary" @click="router\.push\(`\/projects\/\$\{row\.id\}`\)">详情<\/el-button>/);
    expect(listSrc).not.toMatch(/<el-button v-if="isAdmin"[^>]*>详情/);
  });
});

describe('统一「项目不存在」空态组件', () => {
  const nfSrc = readFileSync(join(__dirname, '..', 'components', 'ProjectNotFound.vue'), 'utf8');

  it('文案与服务端 404 同形：标题「项目不存在」，绝不出现「无权访问/没有权限」字样（防枚举）', () => {
    expect(nfSrc).toMatch(/title="项目不存在"/);
    expect(nfSrc).not.toMatch(/无权访问|没有权限|权限不足/);
  });

  it('带返回出口：回项目列表（/）', () => {
    expect(nfSrc).toMatch(/返回项目列表/);
    expect(nfSrc).toMatch(/router\.push\('\/'\)/);
  });
});

describe('详情页 404 态（GET /projects/:id 直连）', () => {
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');

  it('refresh 捕获 404：置 notFound、清空项目行、停 5s 轮询；其它错误维持既有抛出（网络错误不误报）', () => {
    expect(detailSrc).toMatch(/\.response\?\.status === 404/);
    expect(detailSrc).toMatch(/notFound\.value = true;\s*\n\s*p\.value = undefined;\s*\n\s*clearInterval\(timer\);\s*\n\s*timer = undefined;\s*\n\s*return;/);
    expect(detailSrc).toMatch(/throw e;/);
    // 成功路径要复位（轮询周期内项目先在后又 404 之外的顺序不残留错误态）
    expect(detailSrc).toMatch(/notFound\.value = false;/);
  });

  it('轮询只在项目存在时启动（首拉即 404 不再起 5s 定时器）', () => {
    expect(detailSrc).toMatch(/if \(!notFound\.value\) timer = setInterval\(refresh, 5000\)/);
  });

  it('模板在 notFound 态渲染统一空态（替代此前的空白页）', () => {
    // web-ui-refresh 终审修复：ProjectNotFound 外包 kb-page div（详情页内容区补留白），v-else-if 语义不变
    expect(detailSrc).toMatch(/<div v-else-if="notFound" class="kb-page"><ProjectNotFound \/><\/div>/);
  });
});

describe('三个 slug 直连页 find 不到 → 404 态（/history /browse /diff）', () => {
  const historySrc = readFileSync(join(__dirname, 'HistoryView.vue'), 'utf8');
  const browseSrc = readFileSync(join(__dirname, 'BrowseView.vue'), 'utf8');
  const diffSrc = readFileSync(join(__dirname, 'CommitDiffView.vue'), 'utf8');

  it.each([
    ['HistoryView', historySrc],
    ['BrowseView', browseSrc],
    ['CommitDiffView', diffSrc],
  ] as const)('%s：名单过滤后 find 不到置 notFound，模板渲染统一空态（不渲染半空布局）', (_name, src) => {
    expect(src).toMatch(/notFound\.value = project\.value === null;/);
    expect(src).toMatch(/<ProjectNotFound v-if="notFound" \/>/);
    expect(src).toMatch(/import ProjectNotFound from '\.\.\/components\/ProjectNotFound\.vue';/);
  });

  it('历史页两处项目解析（onMounted + watch fullPath）收敛到同一 resolveProject，find-null 判定不漂移', () => {
    expect(historySrc).toMatch(/async function resolveProject\(\): Promise<void> \{/);
    expect(historySrc).toMatch(/notFound\.value = project\.value === null;/);
    // watch 内不再残留第二份裸 find（留一份必然与 resolveProject 漂移）
    expect(historySrc).not.toMatch(/watch\(\(\) => route\.fullPath[\s\S]*?list\.find\(/);
  });
});

describe('管理面委托接线（project-admin-delegation）', () => {
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');
  const listSrc = readFileSync(join(__dirname, 'ProjectListView.vue'), 'utf8');
  const apiSrc = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');

  it('详情页判定收敛到 canManage，isAdmin 只用于两处 INFRA_FIELDS 段（维护状态 / SVN 凭据）', () => {
    expect(detailSrc).toMatch(/const canManage = computed\(\(\) => isAdmin\.value \|\| !!p\.value\);/);
    // design §3.11：项目管理员碰 INFRA_FIELDS（停用、凭据）会被后端 403 ⇒ UI 提前隐藏 ⇒
    // 详情页 isAdmin 门控恰好两处：维护状态段 + 凭据更换段（年度轮换入口），别处一律 canManage
    expect(detailSrc.match(/v-if="isAdmin"/g)?.length).toBe(2);
    expect(detailSrc).toMatch(/v-if="isAdmin"[^>]*>\s*<div class="ai-settings-title">维护状态/);
    expect(detailSrc).toMatch(/v-if="isAdmin"[^>]*>\s*<div class="ai-settings-title">SVN 凭据/);
  });

  it('六处门控一致：同步/重建、AI 初审卡、名单卡、自动评审卡、评审人设置卡（模板 5 处）+ events 拉取与 loadAccess（script 2 处）', () => {
    // 锚定元素标签（<tag v-if="canManage"）计数，模板恰好 5 处；script 注释里的字样（refresh 404 分支旁）不算门控。
    // multi-reviewer-consensus 的评审人设置卡是第 4 张 canManage 门控管理卡，review-config-ui 的
    // 自动评审卡是第 5 张——丢掉任何一张卡都会让计数变小而变红，钉力不变。
    expect(detailSrc.match(/<[a-z-]+ v-if="canManage"/g)?.length).toBe(5);
    expect(detailSrc).toMatch(/if \(canManage\.value\) events\.value/);
    expect(detailSrc).toMatch(/if \(canManage\.value\) await loadAccess\(\);/);
  });

  it('自动评审配置块接线（review-config-ui）：开关/时限绑 rvCfg，保存走 updateProjectReviewConfig', () => {
    expect(detailSrc).toMatch(/<el-switch v-model="rvCfg\.autoReview" size="small" \/>/);
    expect(detailSrc).toMatch(/<el-input-number v-model="rvCfg\.reviewTimeoutHours" :min="1"/);
    expect(detailSrc).toMatch(/<el-input-number v-model="rvCfg\.reviewEscalateHours" :min="1"/);
    expect(detailSrc).toMatch(/await updateProjectReviewConfig\(Number\(id\), \{/);
    // 清空时限必须显式转 null（清除项目级覆盖）：undefined 会被 JSON.stringify 丢弃、PATCH 静默变成「未提交」
    expect(detailSrc).toMatch(/reviewTimeoutHours: rvCfg\.value\.reviewTimeoutHours \?\? null/);
    expect(detailSrc).toMatch(/reviewEscalateHours: rvCfg\.value\.reviewEscalateHours \?\? null/);
    // 防轮询覆盖：draft 只在首次拿到项目行时初始化（aiCfg 同款 init-once 口径）
    expect(detailSrc).toMatch(/if \(!v \|\| rvCfgInit\) return;/);
    expect(apiSrc).toMatch(/export function updateProjectReviewConfig\(/);
  });

  it('名单卡选人切到受限选人端点（api.searchAccessUsers(Number(id), q)），本文件不再直调全局用户检索', () => {
    expect(detailSrc).toMatch(/:remote-method="onSearchAccessUsers"/);
    expect(detailSrc).toMatch(/await searchAccessUsers\(Number\(id\), q\.trim\(\)\)/);
    expect(detailSrc).not.toMatch(/[^s]searchUsers\(/);   // 不残留对 /admin/users 选人的直调
  });

  it('api.ts 新增受限选人 helper（GET /admin/projects/:id/access/users）且既有 searchUsers 保留', () => {
    expect(apiSrc).toMatch(/export function searchAccessUsers\(projectId: number, q: string\): Promise<AccessUserOption\[\]>/);
    expect(apiSrc).toMatch(/\/admin\/projects\/\$\{projectId\}\/access\/users/);
    expect(apiSrc).toMatch(/export function searchUsers\(q: string\): Promise<UserAdminItem\[\]>/);
  });

  it('列表：同步按钮全员渲染、导入保持 isAdmin（防回退到整组 isAdmin 包裹）', () => {
    expect(listSrc).toMatch(/<el-button v-if="isAdmin" size="small" @click="trigger\(row, 'import'\)">导入<\/el-button>/);
    expect(listSrc).not.toMatch(/<template v-if="isAdmin">/);
  });
});
