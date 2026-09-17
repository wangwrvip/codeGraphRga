## Context

检索/浏览/历史（change 3）与评审通知（change 4）已交付后，本 change 补齐智能化两块：RAG 问答与 MCP 开放。内网 LLM 服务（OpenAI 兼容）为既定输入；"检索先行、LLM 只做解释"是 brainstorming 定案的防幻觉原则。code-graph-rag 经评估降级为备选（如需 NL→Cypher/死代码检测再评估引入），本 change 不依赖它。

## Goals / Non-Goals

**Goals:**
- 自然语言问答带可验证的代码定位
- MCP 让外部 AI 工具（Claude Code 优先）直查知识库
- LLM 故障时功能优雅降级

**Non-Goals:**
- code-graph-rag 引入（备选，不在本期）
- 多模态、语音
- 跨项目联合推理（按项目问答）

## Decisions

1. **RAG 流水线固定为"检索→组装→生成"**：检索用 codegraph-client（buildContext 为主、符号查询补准）；组装按优先级（符号源码>调用关系>项目 README）在 8k 预算内截断；生成走内网 LLM SSE 流式。不在生成阶段给模型任何检索工具——防幻觉靠上下文封闭 + prompt 约束 + 引用锚点（回答中的符号必须出现在检索结果中，后处理校验，未命中则剥离该句并标注）。
2. **缓存键 = hash(问题 + project + 当前 revision)**：revision 变化即失效，天然保鲜；缓存存 PG（qa_cache 表），命中标注。
3. **MCP 独立进程而非挂 api**：mcp server 是 stdio/独立端口服务，生命周期与 api 解耦（AI 工具长连接，重启互不影响）；复用 packages/codegraph-client 与 svn-client，工具实现与 api 共享 service 层（放 packages/shared 或独立 kb-core 包，避免 api↔mcp 互相依赖）。
4. **工具面三个够用**：`kb_explore`（检索：符号/调用链/影响面）、`kb_svn_history`（log/diff）、`kb_projects`（元信息）。刻意不做写类工具——MCP 面只读，与平台只读原则一致。
5. **PAT 鉴权**：沿用 change 2 预留的 personal access token（生成/吊销页面在个人设置）；MCP 连接配置 token（header/env）；工具注册按角色过滤。
6. **降级三级**：LLM 超时→重试一次→纯检索结果 + "AI 暂不可用"标注；检索也为空→明确"未找到"应答。

## Risks / Trade-offs

- [内网 LLM 兼容性（非标准 OpenAI 字段/SSE 差异）] → 适配层收敛在 llm-client 包，冒烟测试覆盖流式；不兼容场景降级为非流式。
- [回答幻觉（编造符号）] → 决策 1 的引用锚点校验；未通过校验的回答标记"未经验证"。
- [MCP 滥用（token 泄露）] → token 可吊销 + 访问日志（复用 sync_events 审计通道扩展 kind=mcp）；限流（用户级 QPS）。
- [大仓库 buildContext 慢] → 检索超时阈值 + 结果条数上限，超时返回部分结果并标注。

## Migration Plan

1. llm-client 包（内网 LLM 适配 + SSE）+ 冒烟
2. 问答服务：检索组装、预算截断、引用校验、缓存、降级；SSE 端点
3. 问答前端：会话 UI、来源引用链接、缓存/降级标注
4. MCP server 进程：三工具 + PAT 鉴权 + 审计/限流；compose 接入
5. Claude Code 实测接入（本仓库会话直接连 MCP 查 FGV100）
6. 文档：问答使用指南、MCP 配置说明（含 Claude Code 接入示例）
