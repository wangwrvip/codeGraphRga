import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 评审详情页的**接线纪律**（本仓 .vue 组件不做单测，故用源码断言把守接线本身）。
 *
 * 背景（T7 遗留）：`ImpactPanel.vue` 与 `fetchCommitImpact()` 交付后**生产路径零调用方**，
 * 而「组件已交付但永远没人用」**不会让任何测试失败**——这是本 change 反复出现的失败模式
 * （前两例：T12 的 no-op 超时 hook、T13 的 aiQueue 入队）。本文件把「详情页真的接了它们」
 * 钉成可执行的断言，使「有人把接线拆掉」必然变红。
 *
 * 为什么断言源码而不挂载渲染：本仓**没有组件测试基建**（无 jsdom / @vue/test-utils，
 * `vitest.config.ts` 的 `environment: 'node'`），`build-script.spec.ts` 已把这条事实写成
 * 「构建期 vue-tsc 是组件模板与 props 类型唯一的自动化防线」。因此模板层由 `vue-tsc` 把守，
 * 取数接线由本文件把守；两者都不去引入新的测试框架。
 */
describe('评审详情页接线', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const panelSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewFilesPanel.vue'), 'utf8');
  const listSrc = readFileSync(join(__dirname, 'ReviewListView.vue'), 'utf8');

  it('真的引用了 ImpactPanel 并在模板里挂载它（T7 遗留：交付物不得无调用方）', () => {
    expect(detailSrc).toMatch(/import\s+ImpactPanel\s+from\s+'\.\.\/components\/ImpactPanel\.vue'/);
    expect(detailSrc).toMatch(/<ImpactPanel\b/);
  });

  it('真的调用了 fetchCommitImpact，且入参取自该评审的 projectId 与 revision', () => {
    expect(detailSrc).toMatch(/fetchCommitImpact\s*\(/);
    // 入参必须是评审自身的项目与修订号，不能是常量或别的来源
    expect(detailSrc).toMatch(/fetchCommitImpact\([^)]*projectId[^)]*revision[^)]*\)/s);
  });

  it('变更文件面板被挂载且拿到本评审的 id：清单/单文件 diff 都由面板自取（详情页不再自拉 diff）', () => {
    expect(detailSrc).toMatch(/import\s+ReviewFilesPanel\s+from\s+'\.\.\/components\/ReviewFilesPanel\.vue'/);
    expect(detailSrc).toMatch(/<ReviewFilesPanel\b[^>]*:review-id="reviewId"/);
  });

  it('面板真的取数：清单走 fetchReviewFiles，点文件按需走 fetchReviewFileDiff（列表不回 hunks）', () => {
    expect(panelSrc).toMatch(/fetchReviewFiles\s*\(\s*props\.reviewId\s*\)/);
    expect(panelSrc).toMatch(/fetchReviewFileDiff\s*\(\s*props\.reviewId\s*,\s*f\.path\s*\)/);
    // 按需加载的纪律：DiffViewer 只收到单文件数组，不得把整份清单的 diff 一次拖回来
    expect(panelSrc).toMatch(/<DiffViewer\s+:files="\[file\]"/);
  });

  it('两种降级各自渲染：影响面走 ImpactPanel，diff 走面板自己的状态机，互不遮蔽', () => {
    // 影响面：合成 unavailable 时交给 ImpactPanel 自己显示降级提示（200 那一路）
    expect(detailSrc).toMatch(/impactSectionState/);
    // diff：svn 不可达的 503 必须有独立的错误呈现（状态机 + 专属文案），不能被影响面的 200 掩盖
    expect(panelSrc).toMatch(/fileDiffState\s*\(/);
    expect(panelSrc).toMatch(/fileDiffErrorText\s*\(/);
  });

  it('面板的清单逻辑来自 view-model 纯函数（过滤/建树/平铺/徽标/统计条），不在 SFC 里再写一份', () => {
    expect(panelSrc).toMatch(/filterFiles\s*\(/);
    expect(panelSrc).toMatch(/buildFileTree\s*\(/);
    expect(panelSrc).toMatch(/flattenFileTree\s*\(/);
    expect(panelSrc).toMatch(/fileRowBadges\s*\(/);
    expect(panelSrc).toMatch(/filesSummary\s*\(/);
  });

  it('清单是可展开/收起的文件树（GitHub 提交页同款）：目录行切换展开态、只有文件行走 open', () => {
    // 展开集合 + 切换函数：目录行的全部职责就是加/删自己
    expect(panelSrc).toMatch(/expandedDirs/);
    expect(panelSrc).toMatch(/function toggleDir/);
    // 行点击按行类型分发：目录行绝不能触发取数（open 只该出现在 file 分支）
    expect(panelSrc).toMatch(/function onRowClick/);
    expect(panelSrc).toMatch(/row\.kind === 'dir'[\s\S]{0,80}toggleDir/);
    // 清单加载后默认全展开（collectDirPaths），过滤态强制全展开（命中文件的祖先必须可见）
    expect(panelSrc).toMatch(/collectDirPaths\s*\(/);
  });

  it('每行有浏览页链接（buildBrowseUrl + 站内 router.push，不逐行实例化 router-link），且注明是工作副本现状而非评审版本', () => {
    // 链接是普通 <a>：两千行清单里逐行 router-link 组件实例是大目录展开/收起卡顿的主因之一
    expect(panelSrc).toMatch(/buildBrowseUrl\s*\(/);
    expect(panelSrc).toMatch(/<a[^>]*class="browse"/s);
    expect(panelSrc).toMatch(/router\.push\s*\(/);
    expect(panelSrc).toMatch(/工作副本现状，非评审版本/);
  });

  it('大清单分批渲染：v-for 只吃配额内行集，配额由宏任务逐批放行（实测 1714 行挤在一个目录，一次全挂冻结主线程秒级）', () => {
    expect(panelSrc).toMatch(/v-for="row in visibleRows"/);
    expect(panelSrc).toMatch(/renderQuota/);
    // 放行泵：setTimeout 宏任务追加，而不是同一帧里同步挂完全部行
    expect(panelSrc).toMatch(/setTimeout/);
    // 配额未放完时有可见提示（用户能看到树还在补齐，不是卡死）
    expect(panelSrc).toMatch(/正在展开剩余/);
  });

  it('表态按钮经 canVoteReview + voteAvailability 显隐，且注释点明服务端才是权威', () => {
    expect(detailSrc).toMatch(/canVoteReview\s*\(/);
    // 模板门控走 vote.canVote（voteAvailability 的裁决），不可投时展示 vote.reason
    expect(detailSrc).toMatch(/v-if="detail && vote\.canVote"/);
    expect(detailSrc).toMatch(/vote\.reason/);
    // 前端显隐只是体验：注释必须写明服务端仍会 403，避免后来人把它当鉴权
    expect(detailSrc).toMatch(/403|服务端/);
  });

  it('提交评论只传 path/line/body（authorId/source/engine 会被 whitelist 剥掉，传了就是误会）', () => {
    const call = detailSrc.match(/addReviewComment\s*\([^;]*?\)/s)?.[0] ?? '';
    expect(call).not.toMatch(/authorId|source\s*:|engine\s*:/);
  });

  it('分批评审：详情页真的接了 aiBatchNotice 提示条，列表标签字典含 partial（ai-review-batching）', () => {
    expect(detailSrc).toMatch(/aiBatchNotice\s*\(/);
    expect(detailSrc).toMatch(/<el-alert[^>]*ai-batch-notice/);
    expect(listSrc).toMatch(/partial:\s*'部分完成'/);
  });
});

/**
 * N-6：行级评论的入口接线。
 *
 * 原实现里 `anchorTargets()` 只从**已存在的人工行级评论**派生锚点 ⇒ 页面在首次使用前恒为空、
 * **没有任何 UI 路径能产生 `{path, line}`**（只能裸 REST 写），「文件+行号清单 + 锚点按钮」
 * 这条替代路径上根本没有可点的东西。本组把「表单真的存在、真的接进详情页」钉成断言：
 * 拆掉任何一半都会变红（组件不做渲染单测，理由见 review-detail-wiring.spec.ts 文件头）。
 */
describe('行级评论输入表单的接线（N-6）', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const listSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewCommentList.vue'), 'utf8');

  it('详情页把变更文件列表传给了评论组件（下拉的候选项来自它）', () => {
    expect(detailSrc).toMatch(/<ReviewCommentList\b[^>]*:files=/s);
    expect(detailSrc).toMatch(/:files="detail\.changedFiles"/);
  });

  it('评论组件有「文件 + 行号」两个输入，且文件可自由输入（变更文件为空时不能又变成死路）', () => {
    expect(listSrc).toMatch(/<el-select\b[^>]*allow-create/s);
    expect(listSrc).toMatch(/<el-input-number\b/);
    expect(listSrc).toMatch(/parseAnchorInput\s*\(/); // {path,line} 的成形规则只有一处
  });

  it('表单提交把 {path, line, body} 交给详情页，且详情页真的处理了这个事件', () => {
    expect(listSrc).toMatch(/emit\(\s*'comment'/);
    expect(listSrc).toMatch(/defineEmits<[^>]*comment/);
    expect(detailSrc).toMatch(/@comment=/);
  });

  it('表单的提交口与锚点按钮共用同一个 addReviewComment（两处各写一份必然漂移）', () => {
    const calls = detailSrc.match(/addReviewComment\s*\(/g) ?? [];
    expect(calls).toHaveLength(1);
  });

  it('文案不再声称「点 diff 行打开评论框」这条不存在的路径（口径与实现一致）', () => {
    expect(listSrc).not.toMatch(/本实现没有做/);
    expect(listSrc).not.toMatch(/退为这份/);
  });
});

/**
 * 返回与状态保留（原始需求：评审列表在第 2 页点进详情，返回后仍在第 2 页、
 * 滚动位置还原）。三件套缺一即破：
 *   ① 列表被 keep-alive 缓存 → 页码/过滤条件随组件状态保留；
 *   ② 路由 scrollBehavior 的 savedPosition → popstate 返回时滚动还原；
 *   ③ 详情页返回按钮走 router.back()（触发 ②），无站内历史兜底回列表。
 * 组件不做渲染单测（理由见文件头），这里钉的是三者的接线关系。
 */
describe('评审详情返回与列表状态保留', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const listSrc = readFileSync(join(__dirname, 'ReviewListView.vue'), 'utf8');
  const appSrc = readFileSync(join(__dirname, '..', 'App.vue'), 'utf8');
  const routerSrc = readFileSync(join(__dirname, '..', 'router.ts'), 'utf8');

  it('详情页有返回按钮：优先 router.back() 回来源页，无站内历史时兜底去评审列表', () => {
    expect(detailSrc).toMatch(/@click="goBack"/);
    expect(detailSrc).toMatch(/router\.back\s*\(\s*\)/);
    expect(detailSrc).toMatch(/router\.push\('\/reviews'\)/);
  });

  it('列表被 keep-alive 缓存：App.vue include 且 ReviewListView 有组件名（include 按名字匹配）', () => {
    expect(appSrc).toMatch(/<keep-alive[^>]*:include="\['ReviewListView'\]"/);
    expect(listSrc).toMatch(/defineOptions\(\{\s*name:\s*'ReviewListView'/);
  });

  it('路由有 scrollBehavior：返回（popstate）用 savedPosition 还原滚动，正常跳转回顶部', () => {
    expect(routerSrc).toMatch(/scrollBehavior/);
    expect(routerSrc).toMatch(/savedPosition\s*\?\?/);
  });

  it('列表 keep-alive 复活时静默刷新当前页（缓存保留页码/过滤，状态变更回列表可见）', () => {
    expect(listSrc).toMatch(/onActivated/);
  });
});

/**
 * 「AI 初审引擎」切换条 + 重新初审按钮的接线（admin 对比 llm-rag / claude-headless 的入口）。
 * 背景：重跑要花钱调 LLM/claude CLI，且会替换所选引擎的旧意见——这条链上任何一环
 * （前端按钮 → api 端点 → 队列 → worker 的 force/替换语义）掉了都不会有测试变红，
 * 这里把「评审页真的能换引擎重跑」钉成源码断言（.vue 不做渲染单测，理由见文件头）。
 */
describe('评审页 AI 引擎切换与重新初审', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const apiSrc = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');

  it('引擎条真的渲染：两个引擎的 radio + 重新初审按钮，且 admin 专属（isAdmin 守卫）', () => {
    expect(detailSrc).toMatch(/v-if="isAdmin" class="ai-bar"/);
    expect(detailSrc).toMatch(/<el-radio-button value="llm-rag">/);
    expect(detailSrc).toMatch(/<el-radio-button value="claude-headless">/);
    expect(detailSrc).toMatch(/@click="rerunAi"/);
  });

  it('重跑真的发起：rerunAiReview 带本页评审 id 与所选引擎，403 给「仅管理员」文案', () => {
    expect(detailSrc).toMatch(/await rerunAiReview\(reviewId, aiEngine\.value\)/);
    expect(detailSrc).toMatch(/仅管理员可重新初审/);
  });

  it('提交后有界轮询：5s 一次，ai_state 离开 pending 即收手，卸载时清定时器', () => {
    expect(detailSrc).toMatch(/pollAi\(24\)/);
    expect(detailSrc).toMatch(/aiState !== 'pending'/);
    expect(detailSrc).toMatch(/onUnmounted\(\(\) => clearTimeout\(aiPollTimer\)\)/);
  });

  it('默认选中上次用的引擎（watch detail 的 aiEngine），未跑过保持 llm-rag', () => {
    expect(detailSrc).toMatch(/watch\(\(\) => detail\.value\?\.review\.aiEngine/);
  });

  it('api 层真的有这两个函数：重跑 POST /reviews/:id/ai-review，项目配置 PATCH /admin/projects/:id', () => {
    expect(apiSrc).toMatch(/export function rerunAiReview\(/);
    expect(apiSrc).toMatch(/\/reviews\/\$\{id\}\/ai-review/);
    expect(apiSrc).toMatch(/export function updateProjectAiConfig\(/);
    expect(apiSrc).toMatch(/\/admin\/projects\/\$\{projectId\}/);
  });

  it('AI 空态文案：unavailable 分支展示 aiError 真实原因（与 failed 同构），不写死「未配置引擎」', () => {
    // 库取证（2026-09-28）：4 笔 ai_state='unavailable' 的 ai_error 全是「LLM 未产出
    // content（reasoning 可能占满预算）」——引擎已配置、是预算长尾失败；写死「未配置
    // 引擎」把排查方向带偏。ai_error 已由 GET /reviews/:id 回传，展示它零新增数据面。
    const unavailableLine = detailSrc.match(/^.*s === 'unavailable'.*$/m)?.[0] ?? '';
    expect(unavailableLine).toContain('AI 初审不可用');
    expect(unavailableLine).toContain('aiError');
    expect(detailSrc).not.toMatch(/未配置引擎/);
  });
});

/**
 * 逐人表态（multi-reviewer-consensus，task 4.1）：1.2 后 transition 词表收敛为
 * approved/rejected（「开始评审」发 'reviewing' 必 400），1.3 的 verdicts/assignees 读面
 * 要真的被评审页消费成「逐人进度 + 表态交互」。这条链上任何一环被拆掉（按钮回退成
 * doTransition、进度区没人渲染、确认框丢掉可附评论）都不会有别的测试变红，
 * 这里按本文件惯例钉成源码断言。
 */
describe('评审页逐人表态（multi-reviewer-consensus）', () => {
  const src = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const api = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');

  it('「开始评审」按钮废止', () => {
    expect(src).not.toMatch(/开始评审/);
  });
  it('transitionReview 只允许 approved/rejected', () => {
    expect(api).toMatch(/transitionReview\(id: number, to: 'approved' \| 'rejected'/);
    expect(api).not.toMatch(/'reviewing' \| 'approved' \| 'rejected'/);
  });
  it('进度区经 verdictProgress 渲染（X/Y + 逐人行）', () => {
    expect(src).toMatch(/verdictProgress/);
    expect(src).toMatch(/已通过/);
  });
  it('表态确认走 ElMessageBox.prompt（可附评论）', () => {
    expect(src).toMatch(/ElMessageBox\.prompt/);
  });
  it('403 文案直接回显服务端', () => {
    expect(src).toMatch(/仅被指派评审人可操作|response\?\.data\?\.message/);
  });
});
