import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * QA / 个人设置相关页面的**接线纪律**（本仓 .vue 组件不做单测，故用源码断言把守接线本身）。
 *
 * 与 `views/notifications-wiring.spec.ts` 同一思路：「组件已交付但生产路径零调用方」不会让
 * 任何测试失败，这里把「页面真的调了对应 api 函数、安全语义真的落在源码里」钉成可执行断言。
 * 本文件按任务分区：当前只含 T6 的 SettingsView（PAT 管理）部分；T10 追加 QaView 部分时
 * 在下方预留分区续写，不动既有分区。
 */

// ---------------------------------------------------------------------------
// SettingsView（PAT 管理）接线（T6）
// ---------------------------------------------------------------------------

describe('个人设置页（PAT 管理）接线', () => {
  const apiSrc = readFileSync(join(__dirname, 'api.ts'), 'utf8');
  const settingsSrc = readFileSync(join(__dirname, 'views', 'SettingsView.vue'), 'utf8');

  it('SettingsView.vue 源码 import 并调用了 createToken/listTokens/revokeToken（三个函数名都出现）', () => {
    // 前缀写错/函数改名都不会让其它用例变红：axios 只是在运行时 404，页面表现为空列表。
    // 源码断言让「拆掉接线」直接变红。
    expect(settingsSrc).toMatch(/createToken\s*\(/);
    expect(settingsSrc).toMatch(/listTokens\s*\(/);
    expect(settingsSrc).toMatch(/revokeToken\s*\(/);
  });

  it('SettingsView.vue 的三个 api 调用都是 await 形态（T6 审查 MINOR-1 收紧：未 await 的Promise 异常不会进本页 catch，页面既不转圈也不报错）', () => {
    // await 形态蕴含「被调用」，故此断言语义是上一条的收紧而非改写；
    // 改成 fire-and-forget（去掉 await）会在这里直接变红。
    expect(settingsSrc).toMatch(/await\s+createToken\s*\(/);
    expect(settingsSrc).toMatch(/await\s+listTokens\s*\(/);
    expect(settingsSrc).toMatch(/await\s+revokeToken\s*\(/);
  });

  it('SettingsView.vue 含「关闭后不可再见」警示文案（一次性明文语义被钉住）', () => {
    // 明文 token 只在 POST 201 回显一次（服务端只存 sha256）。这行警示文案是
    // 「一次性展示」语义在 UI 上的落点——删掉它或退化成可重复查看，这里立刻变红。
    expect(settingsSrc).toContain('关闭后不可再见');
  });

  it('api.ts 导出了 listTokens/createToken/revokeToken 与 TokenInfo', () => {
    expect(apiSrc).toMatch(/export interface TokenInfo\b/);
    expect(apiSrc).toMatch(/export function listTokens\s*\(/);
    expect(apiSrc).toMatch(/export function createToken\s*\(/);
    expect(apiSrc).toMatch(/export function revokeToken\s*\(/);
  });
});

// ---------------------------------------------------------------------------
// QaView 接线（T10 追加——预留分区，勿删此分隔注释）
// ---------------------------------------------------------------------------

describe('问答页（QaView）接线', () => {
  const apiSrc = readFileSync(join(__dirname, 'api.ts'), 'utf8');
  const appSrc = readFileSync(join(__dirname, 'App.vue'), 'utf8');
  const qaViewSrc = readFileSync(join(__dirname, 'views', 'QaView.vue'), 'utf8');

  it('QaView.vue 源码 import view-model 的 createTurn/applyEvent/displayTitle（view-model 被消费）', () => {
    // view-model 是问答页全部可测逻辑的落点；import 一旦拆掉，页面就只剩死模板
    expect(qaViewSrc).toMatch(/import\s*\{[^}]*createTurn[^}]*\}\s*from\s*'\.\/qa-view-model'/);
    expect(qaViewSrc).toMatch(/import\s*\{[^}]*applyEvent[^}]*\}\s*from\s*'\.\/qa-view-model'/);
    expect(qaViewSrc).toMatch(/import\s*\{[^}]*displayTitle[^}]*\}\s*from\s*'\.\/qa-view-model'/);
  });

  it('api.ts 的 askQuestion 消费唯一拆包器 createSseParser（流式读取不得自带第二份拆包实现）', () => {
    // 简报 Step 2 断言 1 的拆分落地：createSseParser 的真实生产消费方是 api 层
    // askQuestion（fetch → getReader → TextDecoder → parser.push → onEvent），
    // QaView 只消费其余三个纯函数——每个 import 都是真实调用，不存在摆设式 import。
    expect(apiSrc).toMatch(/import\s*\{[^}]*createSseParser[^}]*\}\s*from\s*'\.\/views\/qa-view-model'/);
    // 拆包器实现在 view-model 模块里（唯一份），api.ts 里只允许出现 import 不允许出现实现；
    // 声明形态一并拦截：function 声明与 const/let/var 箭头函数（T10 审查 M-2 收紧）
    expect(apiSrc).not.toMatch(/\b(?:function|const|let|var)\s+createSseParser\b/);
  });

  it('QaView.vue 源码调用 askQuestion（api 函数被消费）', () => {
    expect(qaViewSrc).toMatch(/askQuestion\s*\(/);
  });

  it('askQuestion 在进入流式读取前检查 res.ok 与 content-type（429/404 是流前普通 JSON 错误）', () => {
    // T9 契约：并发超限 429、会话不存在 404 都发生在事件流开始之前，以普通 JSON 返回——
    // 不先核对就 getReader 只会读到 HTML/JSON 错误体并静默产出零事件
    expect(apiSrc).toMatch(/res\.ok/);
    expect(apiSrc).toMatch(/text\/event-stream/);
  });

  it('QaView.vue 不出现 markdown 渲染器 import，也不用 v-html（§13.5 纯文本渲染钉住）', () => {
    // 引入任何 markdown 渲染器都违反 §13.5（prompt 要求纯文本作答，渲染层不得自行升级语义）；
    // v-html 会让模型输出绕过纯文本边界直接进 DOM，一并禁掉
    expect(qaViewSrc).not.toMatch(/import\s[^;\n]*\b(marked|markdown-it|showdown|remarkable|micromark|unified|remark|rehype)\b/);
    expect(qaViewSrc).not.toMatch(/v-html/);
  });

  it('api.ts 导出 T9 契约的会话/问答消费面（四件套 + SSE 问答 + shared 事件类型复用）', () => {
    expect(apiSrc).toMatch(/export function listQaSessions\s*\(/);
    expect(apiSrc).toMatch(/export function createQaSession\s*\(/);
    expect(apiSrc).toMatch(/export function fetchQaSession\s*\(/);
    expect(apiSrc).toMatch(/export function deleteQaSession\s*\(/);
    expect(apiSrc).toMatch(/export (async )?function askQuestion\s*\(/);
    // 与 CommitImpact 同模式：类型直接复用 @kb/shared，不手工镜像
    expect(apiSrc).toMatch(/export type \{\s*QaSseEvent,\s*QaCitation,\s*QaDegradedHit\s*\}/);
    expect(apiSrc).toMatch(/export interface QaSessionInfo\b/);
    expect(apiSrc).toMatch(/export interface QaMessageInfo\b/);
  });

  it('问答页红线要素落在模板里：引用链接 router-link、degraded 横幅、cached 徽标、流式光标、Enter 发送', () => {
    // 引用与降级命中都用 router-link :to 跳站内路由（/browse/...），不是 <a href> 整页刷新
    expect(qaViewSrc).toMatch(/<router-link[^>]*:to="c\.url"/);
    expect(qaViewSrc).toMatch(/<router-link[^>]*:to="h\.url"/);
    expect(qaViewSrc).toMatch(/degraded/);
    expect(qaViewSrc).toMatch(/cached/);
    expect(qaViewSrc).toMatch(/notices/);
    expect(qaViewSrc).toMatch(/cursor|光标/);
    // 输入交互：Enter 发送、流式期间禁用
    expect(qaViewSrc).toMatch(/keydown\.enter/i);
    expect(qaViewSrc).toMatch(/:disabled="[^"]*streaming[^"]*"/);
  });

  it('导航挂「问答」入口（App.vue）', () => {
    expect(appSrc).toMatch(/index="\/qa"/);
  });

  it('QaView.vue 两处对话行取尾都有 undefined 守卫（T10 审查 I-1：空 turns 上不得抛 TypeError）', () => {
    // 两条普通可达路径会在空 turns 上取尾得 undefined：
    // ① 流式进行中切换项目清空 turns，流内下一事件到达 onEvent——无守卫时抛错中断
    //    askQuestion 的读取循环，回答中途静默断流无提示；
    // ② 首问建会话失败（createQaSession/listQaSessions 在任何对话行追加之前）直接进
    //    catch——无守卫时 TypeError 吞掉 ElMessage.error，用户得不到任何失败提示。
    expect(qaViewSrc).toMatch(
      /const last = turns\.value\[i\];\s*if \(!last \|\| last\.role !== 'assistant'\) return;/,
    );
    // catch 侧用「有尾且为助手回合」的正向合取守卫包裹回合修复（不带早退 return），
    // 失败 toast 落在守卫之外恒执行——空 turns 时跳过修复但保留提示
    expect(qaViewSrc).toMatch(/if \(last && last\.role === 'assistant'\) \{/);
  });

  it('问答页项目下拉在流式期间禁用（T10 审查 I-1：流式中切项目清空 turns 会撕裂进行中的回合）', () => {
    // 与同页输入框/发送键同款 :disabled="streaming"，从交互源头阻断切换；
    // onEvent 的取尾守卫是纵深防御，两者叠加闭环
    expect(qaViewSrc).toMatch(/<el-select[^>]*:disabled="streaming"[^>]*>/);
  });
});
