import { createHash } from 'node:crypto';
import type { QaHistoryTurn } from './assemble-context';

/**
 * §5.5 缓存键与重复短路——纯函数、零 IO，唯一调用方是 qa.service（T9）。
 * 键语义：归一问题 + 项目 + maxRev（commits 表 max(revision)，知识状态推进即天然失效）
 * + 历史指纹（被纳入 prompt 的先前轮次序列）。重复短路补齐「同会话连续问同一问题」场景
 * （指纹含上一轮，缓存键对该场景必 miss，故独立判定）。
 */

/** sha256 → 64 位小写十六进制；输入一律按 UTF-8 编码 */
function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** 问题归一：去首尾空白 + 连续空白折叠为单空格（多打空格/换行的同问题视作同一问） */
export function normalizeQuestion(q: string): string {
  return q.trim().replace(/\s+/g, ' ');
}

/**
 * 历史指纹：sha256(JSON 序列化的 [role, content] 对序列)。空序列序列化为空数组字面量，
 * 有稳定指纹 ⇒ 不同会话的相同首问（空历史）互相命中。
 */
export function historyFingerprint(turns: QaHistoryTurn[]): string {
  return sha256Hex(JSON.stringify(turns.map((t) => [t.role, t.content])));
}

/**
 * QA 缓存键：四元组 JSON 序列化后取 sha256（64 hex）。
 * JSON 数组形态做分隔，避免各字段拼接时的歧义（如问题里含分隔符）。
 */
export function qaCacheKey(normalized: string, projectId: number, maxRev: number | null, fingerprint: string): string {
  return sha256Hex(JSON.stringify([normalized, projectId, maxRev, fingerprint]));
}

/** 重复短路判定：本问与同会话上一条 user 消息归一后逐字相同；无上一条消息（null）→ false */
export function isRepeatOfLast(question: string, lastUserContent: string | null): boolean {
  if (lastUserContent === null) return false;
  return normalizeQuestion(question) === normalizeQuestion(lastUserContent);
}

/**
 * 第三级「未找到」的固定文案（正常终态，不是错误）。放在本文件而非 qa.service：重复短路的
 * 失败答案判定（shouldReplayRepeat）要**逐字**比对它，落库方与判定方共用同一来源，
 * 两份文案各自维护必然漂移——漂移之日就是「未找到」答案被错误回放之日。
 */
export const NOT_FOUND_TEXT = '未在知识库中找到相关代码，请尝试改用代码中的英文标识符（符号名、函数名）提问。';

/**
 * 重复短路是否回放上一轮答案（§5.5 补丁：失败答案放行重跑）。判定纯函数、零 IO：
 * - 非重复 / 上一答不存在 → false（照常走流水线）；
 * - 上一答 degraded=true（二级降级）或内容逐字等于 NOT_FOUND_TEXT（第三级终态）→ false
 *   ——回放失败答案等于把「这一轮没答上」钉死成「这个会话永远答不上」（fgv100 实测事故
 *   根源：用户重问想重试，得到的还是「未找到」的回放）；重跑成本只是一次正常流水线，
 *   且这两类终态本来就不写缓存，重跑后命中改善即得新答案；
 * - 其余（重复且上一答正常）→ true，零 LLM 回放。
 */
export function shouldReplayRepeat(isRepeat: boolean, last: { content: string; degraded: boolean } | null): boolean {
  if (!isRepeat || last === null) return false;
  return !last.degraded && last.content !== NOT_FOUND_TEXT;
}
