import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { In } from 'typeorm';
import type { DataSource, Repository } from 'typeorm';
import type { QaCitation } from '@kb/shared';
import { QA_SESSION_TITLE_MAX } from '@kb/shared';
import { canAccess, getProjectRowCore, ProjectNotFoundError, visibleProjectIds, type Viewer } from '@kb/kb-core';
import { QaMessageEntity, QaSessionEntity } from '@kb/db';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { QaHistoryTurn } from './assemble-context';

/**
 * §5.7 多轮会话的持久面：会话 CRUD + 消息追加/回读。归属红线：所有按 id 的读写都带
 * userId 条件（userId 一律来自 req.session.userId，绝不收 body/query），他人资源一律
 * 404 不区分原因（不泄露存在性）。
 */

/** 会话列表/详情用的会话视图（时间统一 ISO 字符串） */
export interface QaSessionSummary {
  id: number;
  projectId: number;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/** 会话详情里的单条消息视图 */
export interface QaMessageView {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  citations: QaCitation[] | null;
  cached: boolean;
  degraded: boolean;
  createdAt: string;
}

export interface AppendAssistantFlags {
  cached: boolean;
  degraded: boolean;
}

@Injectable()
export class QaSessionService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  private get sessions(): Repository<QaSessionEntity> {
    return this.ds.getRepository(QaSessionEntity);
  }
  private get messages(): Repository<QaMessageEntity> {
    return this.ds.getRepository(QaMessageEntity);
  }

  /** 创建会话；项目不存在**或对 viewer 不可见** → 404「项目不存在」（同形，防枚举） */
  async create(userId: number, projectId: number, viewer?: Viewer): Promise<{ id: number }> {
    try {
      await getProjectRowCore(this.ds, projectId);
    } catch (e) {
      if (e instanceof ProjectNotFoundError) throw new NotFoundException('项目不存在');
      throw e;
    }
    if (viewer && viewer.role !== 'admin' && !(await canAccess(this.ds, viewer, projectId))) {
      throw new NotFoundException('项目不存在');
    }
    const saved = await this.sessions.insert({ userId, projectId, title: '新会话' });
    return { id: saved.identifiers[0].id as number };
  }

  /** 本人会话列表（projectId 可选过滤），id 倒序；user 追加可见项目集过滤 */
  async list(userId: number, projectId: number | undefined, viewer?: Viewer): Promise<QaSessionSummary[]> {
    let visible: number[] | null = null;
    if (viewer && viewer.role !== 'admin') {
      visible = await visibleProjectIds(this.ds, viewer);
      if (visible !== null) {
        if (visible.length === 0) return [];
        if (projectId !== undefined && !visible.includes(projectId)) return [];
      }
    }
    const where = visible
      ? { userId, projectId: projectId ?? In(visible) }
      : projectId === undefined
        ? { userId }
        : { userId, projectId };
    const rows = await this.sessions.find({ where, order: { id: 'DESC' } });
    return rows.map(toSummary);
  }

  /** 本人会话 + 全量消息（id 升序）；非本人/不存在 → 404 不区分原因；本人会话但项目不可见 → 404「项目不存在」 */
  async getWithMessages(userId: number, sessionId: number, viewer?: Viewer): Promise<{ session: QaSessionSummary; messages: QaMessageView[] }> {
    const session = await this.sessions.findOne({ where: { id: sessionId, userId } });
    if (!session) throw new NotFoundException('会话不存在');
    if (viewer && viewer.role !== 'admin' && !(await canAccess(this.ds, viewer, session.projectId))) {
      throw new NotFoundException('项目不存在');
    }
    const rows = await this.messages.find({ where: { sessionId }, order: { id: 'ASC' } });
    return { session: toSummary(session), messages: rows.map(toMessageView) };
  }

  /** 删除会话：直接删行；qa_cache 不动（§5.7——缓存键含 maxRev/指纹，跨会话命中是特性）。本人会话但项目不可见 → 404「项目不存在」 */
  async remove(userId: number, sessionId: number, viewer?: Viewer): Promise<void> {
    const session = await this.sessions.findOne({ where: { id: sessionId, userId } });
    if (!session) throw new NotFoundException('会话不存在');
    if (viewer && viewer.role !== 'admin' && !(await canAccess(this.ds, viewer, session.projectId))) {
      throw new NotFoundException('项目不存在');
    }
    const result = await this.sessions.delete({ id: sessionId, userId });
    // 并发双删竞态（最终审查 F1）：findOne 命中后行被并发请求删掉 → delete 影响 0 行，
    // 资源已不存在——与 findOne 未命中同形 404，不回假成功。
    if ((result.affected ?? 0) === 0) throw new NotFoundException('会话不存在');
  }

  /** 追加用户消息 */
  async appendUser(sessionId: number, content: string): Promise<{ id: number }> {
    const saved = await this.messages.insert({ sessionId, role: 'user', content, citations: null, cached: false, degraded: false });
    return { id: saved.identifiers[0].id as number };
  }

  /** 追加完整 assistant 消息（回放路径落 cached=true；citations 存 jsonb） */
  async appendAssistant(sessionId: number, content: string, citations: QaCitation[] | null, flags: AppendAssistantFlags): Promise<{ id: number }> {
    const saved = await this.messages.insert({ sessionId, role: 'assistant', content, citations, cached: flags.cached, degraded: flags.degraded });
    return { id: saved.identifiers[0].id as number };
  }

  /**
   * 首问成标题：调用点在 appendUser 之后——会话恰好只有 1 条消息 ⟺ 本问是首问
   * （重复短路/追问时 count > 1，天然不触发）；超 QA_SESSION_TITLE_MAX 截断。
   */
  async titleFromFirstQuestion(sessionId: number, question: string): Promise<void> {
    const count = await this.messages.count({ where: { sessionId } });
    if (count !== 1) return;
    const title = question.length > QA_SESSION_TITLE_MAX ? question.slice(0, QA_SESSION_TITLE_MAX) : question;
    await this.sessions.update(sessionId, { title });
  }

  /** 全量历史轮次（id 升序）；轮数截断在编排/assembleQaContext 侧做 */
  async historyTurns(sessionId: number): Promise<QaHistoryTurn[]> {
    const rows = await this.messages.find({ where: { sessionId }, order: { id: 'ASC' } });
    return rows.map((r) => ({ role: r.role, content: r.content }));
  }

  /** 上一条 user 消息内容；无 → null（重复短路判据，须在 appendUser 之前读取） */
  async lastUserContent(sessionId: number): Promise<string | null> {
    const row = await this.messages.findOne({ where: { sessionId, role: 'user' }, order: { id: 'DESC' } });
    return row?.content ?? null;
  }

  /**
   * 上一条 assistant 消息的答案与引用；无 → null（重复短路的回放源）。degraded 一并带回：
   * 重复短路要靠它识别「上一轮是降级答案」并放行重跑（qa_messages.degraded 落库列）。
   */
  async lastAssistantAnswer(sessionId: number): Promise<{ content: string; citations: QaCitation[] | null; degraded: boolean } | null> {
    const row = await this.messages.findOne({ where: { sessionId, role: 'assistant' }, order: { id: 'DESC' } });
    if (!row) return null;
    return { content: row.content, citations: row.citations, degraded: row.degraded };
  }

  /**
   * 问答端点的 flush 前归属校验：非本人/不存在/不属于该项目 → 一律 404（Nest 正常 JSON
   * 响应，绝不先开事件流再报错）。
   */
  async assertSessionOwned(userId: number, sessionId: number, projectId: number): Promise<void> {
    const session = await this.sessions.findOne({ where: { id: sessionId, userId } });
    if (!session || session.projectId !== projectId) throw new NotFoundException('会话不存在');
  }

  /**
   * 预分配 assistant 消息行（空内容占位）：meta 必须是首事件且要带真实的 assistantMessageId，
   * 而落库点在编排末尾——先插占位行取 id，终态经 finalizeAssistant 写回同一行；
   * 异常路径由 discardAssistant 清理，不会残留空行。
   */
  async beginAssistant(sessionId: number): Promise<{ id: number }> {
    const saved = await this.messages.insert({ sessionId, role: 'assistant', content: '', citations: null, cached: false, degraded: false });
    return { id: saved.identifiers[0].id as number };
  }

  /** 终态写回占位行：内容/引用/标注一次落库（citations 存 jsonb） */
  async finalizeAssistant(messageId: number, content: string, citations: QaCitation[] | null, flags: AppendAssistantFlags): Promise<void> {
    await this.messages.update(messageId, { content, citations, cached: flags.cached, degraded: flags.degraded });
  }

  /** 占位行的异常清理（编排抛错时 best-effort 删掉空行，不阻塞 error 事件） */
  async discardAssistant(messageId: number): Promise<void> {
    await this.messages.delete(messageId).catch(() => undefined);
  }
}

const toSummary = (row: QaSessionEntity): QaSessionSummary => ({
  id: row.id,
  projectId: row.projectId,
  title: row.title,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const toMessageView = (row: QaMessageEntity): QaMessageView => ({
  id: row.id,
  role: row.role,
  content: row.content,
  citations: row.citations,
  cached: row.cached,
  degraded: row.degraded,
  createdAt: row.createdAt.toISOString(),
});
