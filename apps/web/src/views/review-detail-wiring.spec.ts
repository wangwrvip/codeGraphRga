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
 * N-6：手动行级评论表单的接线。
 *
 * 行级评论主入口是 diff 行尾「＋」；「文件 + 行号」表单保留给二进制文件、无 diff 内容
 * 或存量评审——这些场景没有可点的行内入口。本组把「表单真的存在、真的接进详情页」
 * 钉成断言：拆掉任何一半都会变红（组件不做渲染单测，理由见本文件开头）。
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

  it('手输表单与行内「＋」共用同一个 addReviewComment（两处各写一份必然漂移）', () => {
    const calls = detailSrc.match(/addReviewComment\s*\(/g) ?? [];
    expect(calls).toHaveLength(1);
  });

  it('文案不再声称「点 diff 行打开评论框」这条不存在的路径（口径与实现一致）', () => {
    expect(listSrc).not.toMatch(/本实现没有做/);
    expect(listSrc).not.toMatch(/退为这份/);
  });

  it('逐行评论索引已移除：只保留手动写行级评论表单，正文不重复展开', () => {
    // 锚点列表、失效的「在这一行写评论」与 anchor 事件都已移除
    expect(listSrc).not.toMatch(/commentsAt_\s*\(/);
    expect(listSrc).not.toMatch(/在这一行写评论/);
    expect(listSrc).not.toMatch(/emit\(\s*'anchor'/);
    expect(listSrc).toMatch(/<b>手动写行级评论<\/b>/);
    // 「评审建议」与「AI 意见」两个正文区仍在
    expect(listSrc).toMatch(/<b>评审建议<\/b>/);
    expect(listSrc).toMatch(/<b>AI 意见<\/b>/);
  });

  it('顶部锚点输入框已移除（旧入口会把输入框渲染到屏幕外，点了像没反应）', () => {
    expect(detailSrc).not.toMatch(/openComposer/);
    expect(detailSrc).not.toMatch(/class="composer"/);
    expect(detailSrc).not.toMatch(/@anchor=/);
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

  it('有界轮询：5s 一次（上限常量），ai_state 离开 pending 即收手，卸载时清定时器；OPT-04 首次 pending 也启动', () => {
    expect(detailSrc).toMatch(/const AI_POLL_INTERVAL_MS = 5_000/);
    expect(detailSrc).toMatch(/const AI_POLL_MAX_ATTEMPTS = 60/);
    expect(detailSrc).toMatch(/pollAi\(AI_POLL_MAX_ATTEMPTS\)/);
    expect(detailSrc).toMatch(/aiState !== 'pending'/);
    // OPT-04：首次加载完成后若仍 pending，也要启动同一轮询
    expect(detailSrc).toMatch(/if \(detail\.value\?\.review\.aiState === 'pending'\) pollAi\(AI_POLL_MAX_ATTEMPTS\)/);
    // 卸载清定时器：AI 轮询与转派候选搜索的防抖定时器一起清（review-delegation 追加第二个）
    expect(detailSrc).toMatch(/onUnmounted\(\(\) => \{\s*clearTimeout\(aiPollTimer\);\s*if \(candidateTimer\) clearTimeout\(candidateTimer\);\s*\}\)/);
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
 * 评审转派（review-delegation）：评审页「转派」入口 + 选人框 + 提交的接线。
 * 入口条件与表态完全相同（当前评审人 + 非终态 + 未表态 = vote.canVote），所以按钮挂在同一分支；
 * 任何一环（按钮 → 候选接口 → 转派接口 → 刷新详情）被拆掉都不会有别的测试变红，按本文件惯例钉成源码断言。
 */
describe('评审页转派接线（review-delegation）', () => {
  const src = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const api = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');

  it('「转派」按钮与通过/驳回同在 vote.canVote 分支（当前评审人 + 非终态 + 未表态），不另写一份显隐判定', () => {
    const branch = src.match(/<template v-if="detail && vote\.canVote">([\s\S]*?)<\/template>/)?.[1] ?? '';
    expect(branch).toContain('@click="openDelegate"');
    expect(branch).toContain('转派');
    expect(branch).toContain('doVote(\'approved\')');
    expect(src).not.toMatch(/canDelegate/);
  });

  it('选人框：远程搜索走 fetchDelegationCandidates(reviewId, q)，候选只来自服务端（前端不过滤名单）', () => {
    expect(src).toMatch(/<el-dialog v-model="delegateOpen" title="转派评审"/);
    expect(src).toMatch(/:remote-method="onSearchCandidates"/);
    expect(src).toMatch(/fetchDelegationCandidates\(reviewId, q\.trim\(\)\)/);
    // 下拉直接渲染服务端返回的 candidateOptions：停用/customizer/自己/当前名单的过滤全在服务端
    expect(src).toMatch(/v-for="u in candidateOptions"/);
    expect(src).not.toMatch(/candidateOptions\.filter|u\.disabled/);
  });

  it('提交只发目标 userId：delegateReview(reviewId, delegatePick.value)，成功后 loadDetail 刷新名单', () => {
    expect(src).toMatch(/await delegateReview\(reviewId, delegatePick\.value\)/);
    expect(src).toMatch(/delegateOpen\.value = false;\s*await loadDetail\(\)/);
    // 服务端拒绝原因原样回显（403/409/400），不做本地二次文案
    expect(src).toMatch(/responseMessage\(e, '转派失败'\)/);
  });

  it('api 层真的有这两个函数：候选 GET /reviews/:id/delegation-candidates，转派 POST /reviews/:id/delegate 只发 userId', () => {
    expect(api).toMatch(/export function fetchDelegationCandidates\(/);
    expect(api).toMatch(/\/reviews\/\$\{id\}\/delegation-candidates/);
    expect(api).toMatch(/export function delegateReview\(id: number, userId: number\)/);
    const call = api.match(/delegateReview[\s\S]*?\n\}/)?.[0] ?? '';
    expect(call).toContain('/delegate`');
    expect(call).toMatch(/api\.post<ReviewDetail>\(`\/reviews\/\$\{id\}\/delegate`, \{ userId \}\)/);
    expect(call).not.toMatch(/fromUserId|role/);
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

/**
 * 评论定位（review-detail-locate-comment）：AI 意见/评审建议的 file#L 可一键定位到
 * 变更文件面板并高亮行；定位失败只提示、不改变当前视图。链路跨四个组件，任一环拆掉
 * 都不会让其它测试变红，故按本文件惯例钉成源码断言。
 */
describe('评论定位接线', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const panelSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewFilesPanel.vue'), 'utf8');
  const listSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewCommentList.vue'), 'utf8');
  const diffSrc = readFileSync(join(__dirname, '..', 'components', 'DiffViewer.vue'), 'utf8');

  it('AI 意见与评审建议都提供「定位」，只对带完整锚点的条目显示', () => {
    expect(listSrc).toMatch(/@click="locate\(c\)"/);
    expect(listSrc).toMatch(/v-if="c\.path && c\.line !== null"/);
    expect(listSrc).toMatch(/emit\('locate'/);
  });

  it('详情页接住 locate：面板成功后滚到页面顶部，失败只弹提示', () => {
    expect(detailSrc).toMatch(/@locate="locateComment"/);
    expect(detailSrc).toMatch(/@located="onLocated"/);
    expect(detailSrc).toMatch(/@locate-missed="onLocateMissed"/);
    expect(detailSrc).toMatch(/window\.scrollTo\(\{ top: 0/);
    expect(detailSrc).toMatch(/ElMessage\.warning\(message\)/);
  });

  it('面板先预检再切换文件：文件/行不可定位时只发提示，不改变当前选择', () => {
    expect(panelSrc).toMatch(/hasVisibleNewLine\(/);
    expect(panelSrc).toMatch(/emit\('locateMissed'/);
    expect(panelSrc).toMatch(/emit\('located'/);
    expect(panelSrc).toMatch(/:focus="focus"/);
  });

  it('DiffViewer 只在收到 focus 时滚动容器并高亮；未传时行为不变', () => {
    expect(diffSrc).toMatch(/focus\?:/);
    expect(diffSrc).toMatch(/:data-line="row\.lnAdd"/);
    expect(diffSrc).toMatch(/locate-flash/);
    expect(diffSrc).toMatch(/container\.scrollTo\(/);
    expect(diffSrc).toMatch(/locateMissed/);
  });
});

/**
 * diff 行内评论（review-detail-inline-comments）：人工 + 当前可见 AI 直接贴在对应行下方；
 * 作者可编辑/删除，其他可访问人员可「评论这一行」。AI 过滤/忽略状态提升到详情页，
 * 保证行内与 AI 意见区是同一份可见集合。
 */
describe('diff 行内评论接线', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const panelSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewFilesPanel.vue'), 'utf8');
  const diffSrc = readFileSync(join(__dirname, '..', 'components', 'DiffViewer.vue'), 'utf8');
  const listSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewCommentList.vue'), 'utf8');
  const vmSrc = readFileSync(join(__dirname, 'review-view-model.ts'), 'utf8');

  it('详情页把「人工全集 + 当前可见 AI」传给面板，AI 状态提升为单一来源', () => {
    expect(detailSrc).toMatch(/:comments="inlineComments"/);
    expect(detailSrc).toMatch(/visibleAiComments\(/);
    expect(detailSrc).toMatch(/:ai-filter="aiFilter"/);
    expect(detailSrc).toMatch(/:ignored-ids="aiIgnored"/);
    expect(detailSrc).toMatch(/@ai-filter-change="onAiFilter"/);
    expect(detailSrc).toMatch(/@ignore="ignoreAi"/);
  });

  it('面板把评论与行内操作回调透传给 DiffViewer', () => {
    expect(panelSrc).toMatch(/:comments="comments"/);
    expect(panelSrc).toMatch(/:update-comment="updateComment"/);
    expect(panelSrc).toMatch(/:remove-comment="removeComment"/);
    expect(panelSrc).toMatch(/:adopt-comment="adoptComment"/);
    expect(panelSrc).toMatch(/adoptComment\?:/);
    expect(detailSrc).toMatch(/<ReviewFilesPanel[\s\S]{0,600}:adopt-comment="adoptAi"/);
  });

  it('DiffViewer 按锚点渲染行内评论：AI 带来源标签且可采纳（与 AI 意见区同款合并编辑框）', () => {
    expect(diffSrc).toMatch(/commentsByAnchor\(/);
    expect(diffSrc).toMatch(/class="inline-comments"/);
    expect(diffSrc).toMatch(/AI 生成（/);
    expect(diffSrc).toMatch(/评论这一行/);
    expect(diffSrc).toMatch(/canInlineEdit\(/);
    expect(diffSrc).toMatch(/saveInlineEdit\(/);
    expect(diffSrc).toMatch(/deleteInline\(/);
    expect(diffSrc).toMatch(/item\.comment\.source === 'ai' && commentable/);
    expect(diffSrc).toMatch(/@click="openAdopt\(item\.comment\)"/);
    expect(diffSrc).toMatch(/adoptEditor = ref<\{ id: number; comment: string \} \| null>\(null\)/);
    expect(diffSrc).toMatch(/isAiCommentAdopted\(c, props\.comments \?\? \[\], props\.myId \?\? null\)/);
    expect(diffSrc).toMatch(/<pre class="inline-quote">\{\{ item\.comment\.body \}\}<\/pre>/);
    expect(diffSrc).toMatch(/v-model="adoptEditor\.comment"/);
    expect(diffSrc).toMatch(/adoptedCommentBody\(c\.engine, c\.body, ed\.comment\)/);
    expect(diffSrc).toMatch(/await props\.adoptComment\(c, body\)/);
    expect(diffSrc).toMatch(/adoptComment\?: \(c: ReviewComment, body: string\) => Promise<boolean>/);
  });

  it('AI 过滤/忽略状态从列表提升为 props + 事件（不再有组件内私有 ref）', () => {
    expect(listSrc).toMatch(/aiFilter\?:/);
    expect(listSrc).toMatch(/ignoredIds\?:/);
    expect(listSrc).toMatch(/'ai-filter-change'/);
    expect(listSrc).toMatch(/'ignore'/);
    expect(listSrc).not.toMatch(/const ignored = ref/);
  });

  it('评论按锚点分组的纯函数存在且被 DiffViewer 使用', () => {
    expect(vmSrc).toMatch(/export function commentsByAnchor/);
    expect(vmSrc).toMatch(/export function anchorKey/);
    expect(diffSrc).toMatch(/from '\.\.\/views\/review-view-model'/);
  });

  it('行内评论默认折叠：有评论的行只显示条数提示，点击展开/再点收起', () => {
    // 折叠状态默认空集（全部收起），提示条是唯一默认可见元素
    expect(diffSrc).toMatch(/const expandedAnchors = ref<Set<string>>\(new Set\(\)\)/);
    expect(diffSrc).toMatch(/class="inline-toggle"/);
    expect(diffSrc).toMatch(/条评审建议 ·/);
    expect(diffSrc).toMatch(/展开 ▸/);
    expect(diffSrc).toMatch(/收起 ▴/);
    expect(diffSrc).toMatch(/function toggleInline\(/);
    expect(diffSrc).toMatch(/v-if="isInlineExpanded\(/);
  });

  it('新评论提交成功后自动展开该行，切换文件后回到默认折叠', () => {
    expect(diffSrc).toMatch(/expandInline\(e\.path, e\.line\)/);
    expect(diffSrc).toMatch(/expandedAnchors\.value = new Set\(\)/);
  });
});

/**
 * OPT-01 / OPT-02（TASK-049）：AI 意见区折叠 + 采纳即评论 + 直接评论 AI 意见。
 * 组件不做渲染单测，这里仍用源码断言钉住接线与只读边界。
 */
describe('AI 意见折叠与采纳即评论（OPT-01/02）', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');
  const listSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewCommentList.vue'), 'utf8');
  const diffSrc = readFileSync(join(__dirname, '..', 'components', 'DiffViewer.vue'), 'utf8');
  const panelSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewFilesPanel.vue'), 'utf8');

  it('AI 意见默认折叠并展示摘要条：默认收起的展开态 + 严重度统计 + 展开/收起按钮', () => {
    expect(listSrc).toMatch(/const aiExpanded = ref\(false\)/);
    expect(listSrc).toMatch(/aiSeveritySummary\(/);
    expect(listSrc).toMatch(/aiSummaryText/);
    expect(listSrc).toMatch(/严重 \$\{aiSummary\.value\.error\} · 警告/);
    expect(listSrc).toMatch(/v-if="!aiExpanded" class="none ai-collapsed-hint"/);
    expect(listSrc).toMatch(/展开 ▾/);
    expect(listSrc).toMatch(/收起 ▴/);
    expect(listSrc).toMatch(/function toggleAi\(/);
  });

  it('AI 警示始终保留，且 AI 意见区仍在评审建议之前（不破坏设计 §6）', () => {
    expect(listSrc).toMatch(/以下判定由 AI 生成/);
    expect(listSrc.indexOf('<b>AI 意见</b>')).toBeGreaterThan(-1);
    expect(listSrc.indexOf('<b>评审建议</b>')).toBeGreaterThan(listSrc.indexOf('<b>AI 意见</b>'));
  });

  it('采纳改为打开内联编辑框：只读引用 AI 原文 + 可选采纳评论输入，成功才收起', () => {
    expect(listSrc).toMatch(/adoptEditor = ref<\{ id: number; comment: string \} \| null>\(null\)/);
    expect(listSrc).toMatch(/<pre class="ai-quote">\{\{ c\.body \}\}<\/pre>/);
    expect(listSrc).toMatch(/v-model="adoptEditor\.comment"/);
    expect(listSrc).toMatch(/adoptedCommentBody\(c\.engine, c\.body, editor\.comment\)/);
    expect(listSrc).toMatch(/确认采纳/);
    expect(listSrc).toMatch(/await props\.adoptComment\(c, body\)/);
    expect(detailSrc).toMatch(/:adopt-comment="adoptAi"/);
    expect(detailSrc).not.toMatch(/@adopt=/);
    expect(detailSrc).toMatch(/async function adoptAi\(c: ReviewComment, body: string\): Promise<boolean>/);
  });

  it('采纳与评论已合并：不再渲染独立的「评论」按钮与回复编辑框', () => {
    expect(listSrc).not.toMatch(/openReply/);
    expect(listSrc).not.toMatch(/replyEditor/);
    expect(listSrc).not.toMatch(/>评论</);
    expect(detailSrc).toMatch(/async function submitAtTarget\(target: \{ path\?: string; line\?: number; body: string \}\)/);
  });

  it('采纳评论显示与编辑接线：评审建议/diff 行内分区展示，编辑时 AI 引用只读只改采纳评论', () => {
    expect(listSrc).toMatch(/parseAdoptedCommentBody\(comment\.body, knownAiBodies\.value\)/);
    expect(listSrc).toMatch(/editingParsed = ref<ParsedAdoptedComment \| null>\(null\)/);
    expect(listSrc).toMatch(/buildAdoptedCommentBody\(parsed\.prefix, parsed\.aiBody, editingBody\.value\)/);
    expect(listSrc).toMatch(/<div class="hint">AI 原文（引用内容）：<\/div>/);
    expect(listSrc).toMatch(/<div class="hint adopted-note-label">采纳评论：<\/div>/);
    expect(listSrc).toMatch(/<pre class="ai-quote">\{\{ editingParsed\.aiBody \}\}<\/pre>/);
    expect(diffSrc).toMatch(/parseAdoptedCommentBody\(comment\.body, knownAiBodies\.value\)/);
    expect(diffSrc).toMatch(/inlineEditingParsed = ref<ParsedAdoptedComment \| null>\(null\)/);
    expect(diffSrc).toMatch(/buildAdoptedCommentBody\(parsed\.prefix, parsed\.aiBody, inlineEditingBody\.value\)/);
    expect(diffSrc).toMatch(/<div class="inline-adopt-hint">AI 原文（引用内容）：<\/div>/);
    expect(diffSrc).toMatch(/<div class="inline-adopt-hint">采纳评论：<\/div>/);
    expect(diffSrc).toMatch(/<pre class="inline-quote">\{\{ inlineEditingParsed\.aiBody \}\}<\/pre>/);
    expect(detailSrc).toMatch(/const allAiBodies = computed/);
    expect(detailSrc).toMatch(/:known-ai-bodies="allAiBodies"/);
    expect(panelSrc).toMatch(/:known-ai-bodies="knownAiBodies"/);
  });

  it('分享只读模式隐藏采纳/忽略及采纳编辑框（写入口不出现）', () => {
    expect(listSrc).toMatch(/<span v-if="!readonly" class="ai-actions">/);
    expect(listSrc).toMatch(/v-if="!readonly && adoptEditor && adoptEditor\.id === c\.id"/);
  });
});

/**
 * TASK-050 确定性缺陷（OPT-03/04/05/09/11）：表态后刷新评论、AI 状态提示不被旧意见掩盖、
 * 加载失败不再静默吞成空态、重跑 AI 回显服务端原因。
 */
describe('TASK-050 确定性缺陷接线', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');

  it('OPT-03：表态成功后同时刷新详情与评论列表（附带的整体评论立即可见）', () => {
    expect(detailSrc).toMatch(/transitionReview\(reviewId, to, value\?\.trim\(\) \|\| undefined\);[\s\S]{0,200}Promise\.all\(\[loadDetail\(\), loadComments\(\)\]\)/);
  });

  it('OPT-05：已有 AI 意见且本轮 aiState 为 pending/unavailable/failed 时渲染状态提示条', () => {
    expect(detailSrc).toMatch(/aiStatusNotice/);
    expect(detailSrc).toMatch(/comments\.value\.some\(\(c\) => c\.source === 'ai'\)/);
    expect(detailSrc).toMatch(/AI 初审不可用：/);
    expect(detailSrc).toMatch(/AI 初审进行中/);
    expect(detailSrc).toMatch(/v-if="aiStatusNotice"/);
  });

  it('OPT-09：评论/影响面/当前用户加载失败各自有错误态与重试，不再静默吞掉', () => {
    expect(detailSrc).toMatch(/const commentsError = ref\(''\)/);
    expect(detailSrc).toMatch(/const impactError = ref\(''\)/);
    expect(detailSrc).toMatch(/const meError = ref\(''\)/);
    expect(detailSrc).toMatch(/commentsError\.value = '评论加载失败'/);
    expect(detailSrc).toMatch(/impactError\.value = '影响面加载失败'/);
    expect(detailSrc).toMatch(/meError\.value = '当前用户信息加载失败，无法判断你的评审权限'/);
    expect(detailSrc).toMatch(/v-if="commentsError"/);
    expect(detailSrc).toMatch(/v-if="impactError"/);
    expect(detailSrc).toMatch(/v-if="meError"/);
  });

  it('OPT-11：重跑失败回显服务端 message（项目未开启 AI 初审等 400），不再只给笼统文案', () => {
    expect(detailSrc).toMatch(/responseMessage\(e, '重新初审提交失败'\)/);
  });

  it('OPT-09 回归：影响面请求在详情加载完成后发起，刷新时不会因 detail 为空误报失败', () => {
    const onMountedBody = detailSrc.slice(detailSrc.indexOf('onMounted(async () => {'));
    // onMounted 内先 await loadDetail，再在 Promise.all 里调用 loadImpact
    expect(onMountedBody).toMatch(/await loadDetail\(\);[\s\S]{0,300}loadImpact\(\)/);
    // loadImpact 对 detail 为空有防御，不再用非空断言直接解引用
    const loadImpactBody = detailSrc.slice(detailSrc.indexOf('async function loadImpact'));
    expect(loadImpactBody).not.toContain('detail.value!.review');
    expect(loadImpactBody).toMatch(/if \(!d\) \{ impactLoading\.value = false; return; \}/);
  });
});
