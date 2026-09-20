# Comet Design Handoff

- Change: ai-qa-and-mcp
- Phase: design
- Mode: compact
- Context hash: 4e7f70bce21533ca406a0efeef8010203cdddd34f2acc94329dad5db3fe3f411

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/ai-qa-and-mcp/proposal.md

- Source: openspec/changes/ai-qa-and-mcp/proposal.md
- Lines: 1-27
- SHA256: 3a3f25acf8014060d3de6ff338297a2d3184dd74dd53b0c528c4908fd72e81fc

```md
## Why

检索解决"找得到"，但新人和跨模块协作更需要"问得出"——用自然语言理解陌生代码（如"FGV100 视频流初始化在哪？怎么调用的？"）。同时，知识库应反向服务 AI 工具：通过 MCP 让 Claude Code 等直接查询全部产品线代码与历史，团队在编码现场即享知识库。

## What Changes

- 检索先行的 RAG 问答：codegraph 检索（buildContext/符号查询）组装上下文 → 内网 LLM 流式回答；prompt 约束"仅基于给定上下文"；回答附统一格式定位链接
- 上下文预算控制（默认 8k token 截断，符号源码优先）与问答缓存（同问题+同 revision 窗口）
- LLM 不可用时降级为纯检索结果列表，不影响其他功能
- MCP Server（@modelcontextprotocol/sdk）：暴露检索（explore/符号/调用链）、SVN log/diff、项目元信息三类能力；personal access token 鉴权
- 问答页面：会话式 UI、来源引用可点开到代码浏览器

## Capabilities

### New Capabilities
- `code-qa-rag`: 代码问答——检索先行 RAG、上下文预算、定位链接引用、缓存、降级
- `mcp-access`: MCP 开放——MCP server 工具面、PAT 鉴权、供外部 AI 工具查询知识库

### Modified Capabilities

（无）

## Impact

- api 新增问答模块（SSE 流式）；新增独立 mcp 服务进程（compose 增加 mcp 项）
- 依赖 change 3 的检索封装与统一链接格式、内网 LLM 服务（OpenAI 兼容）
- Claude Code 等 AI 工具获得知识库直查能力（团队日常编码受益）

```

## openspec/changes/ai-qa-and-mcp/design.md

- Source: openspec/changes/ai-qa-and-mcp/design.md
- Lines: 1-40
- SHA256: 7312216b4d328866d555c80bfc4974a839125718dab1f80bfbfae5e39fab729f

```md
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

```

## openspec/changes/ai-qa-and-mcp/tasks.md

- Source: openspec/changes/ai-qa-and-mcp/tasks.md
- Lines: 1-22
- SHA256: debb42c281e30b0c7c940b82c26897c470b4b893d9b55cbae6f805a4545b8fa7

```md
## 1. LLM 适配层

- [ ] 1.1 packages/llm-client：内网 LLM OpenAI 兼容适配（chat + SSE 流式）+ 超时/重试/降级策略 + 冒烟测试

## 2. 问答服务与前端

- [ ] 2.1 问答流水线：codegraph 检索（buildContext+符号）→ 优先级组装（8k 预算截断）→ prompt 约束生成
- [ ] 2.2 引用锚点校验（回答符号必须命中检索结果，未命中剥离并标注）+ qa_cache（hash(问题+project+revision)）
- [ ] 2.3 SSE 问答端点 + 降级三级（重试→纯检索→未找到）
- [ ] 2.4 前端问答页：会话 UI、流式渲染、来源引用定位链接、缓存/降级标注

## 3. MCP Server

- [ ] 3.1 独立 mcp 进程骨架（@modelcontextprotocol/sdk，stdio/端口）+ PAT 鉴权中间件 + 审计/限流
- [ ] 3.2 三工具实现：kb_explore（符号/调用链/影响面）、kb_svn_history（log/diff）、kb_projects（元信息）；与 api 共享 service 层抽取
- [ ] 3.3 compose 接入 mcp 服务项 + 健康检查

## 4. 验证与收尾

- [ ] 4.1 Claude Code 实测接入：本会话/新会话配置 MCP 后完成 FGV100 代码问答与历史查询
- [ ] 4.2 E2E：问答缓存命中、LLM 故障降级、MCP 无效 token 拒绝、user 权限边界
- [ ] 4.3 文档：问答指南、MCP 配置说明（Claude Code 接入示例）、token 管理说明

```

## openspec/changes/ai-qa-and-mcp/specs/code-qa-rag/spec.md

- Source: openspec/changes/ai-qa-and-mcp/specs/code-qa-rag/spec.md
- Lines: 1-30
- SHA256: d1447a3feff64edacacdbc5eb71b2fb9d1becbf18056c831bd9f5dbc40162251

```md
## ADDED Requirements

### Requirement: 检索先行问答
系统 SHALL 采用检索先行架构：用户问题先经 codegraph 检索（符号检索 + 全文检索 + 符号源码片段取回）取得相关源码与结构，再交内网 LLM 生成回答；prompt SHALL 约束模型仅基于给定上下文作答；回答 SHALL 附带来源定位链接（复用统一格式），可跳转代码浏览器。

#### Scenario: 代码定位类问题
- **WHEN** 用户问"FGV100 视频流初始化在哪、被谁调用"
- **THEN** 回答给出相关函数/文件定位链接与调用关系概述，链接可点开对应源码

#### Scenario: 超出知识库范围
- **WHEN** 问题涉及的代码不在检索结果中
- **THEN** 回答明确说明未在知识库中找到，不编造符号或路径

### Requirement: 上下文预算与缓存
问答上下文 SHALL 受 token 预算控制（默认 8k，可配），截断优先级为命中符号源码 > 调用关系 > 文档；相同问题在项目 revision 未变化窗口内 SHALL 命中缓存，避免重复调用 LLM。

#### Scenario: 预算截断
- **WHEN** 检索结果超出预算
- **THEN** 按优先级截断，回答仍可基于保留的核心上下文成立

#### Scenario: 缓存命中
- **WHEN** 同一用户连续问同一问题且项目未更新
- **THEN** 直接返回缓存回答（标注缓存），不产生新 LLM 调用

### Requirement: LLM 降级
内网 LLM 不可用或超时时，问答 SHALL 降级返回纯检索结果列表（符号+定位链接），页面标注"AI 回答暂不可用"；降级 SHALL 不影响平台其他功能。

#### Scenario: LLM 故障
- **WHEN** LLM 服务超时
- **THEN** 用户收到检索结果列表与提示，检索/浏览/评审功能不受影响

```

## openspec/changes/ai-qa-and-mcp/specs/mcp-access/spec.md

- Source: openspec/changes/ai-qa-and-mcp/specs/mcp-access/spec.md
- Lines: 1-23
- SHA256: 811076cde75ac9a4b35e85937f3741864d96be1fcbe51b46317e3d281e571901

```md
## ADDED Requirements

### Requirement: MCP 工具面
系统 SHALL 提供独立 MCP Server（@modelcontextprotocol/sdk），至少暴露三类工具：代码检索（explore 风格查询：符号源码/调用链/影响面）、SVN 历史（log/diff）、项目元信息（产品/项目列表与状态）；工具返回 SHALL 包含与 Web 端一致的定位信息。

#### Scenario: Claude Code 查询
- **WHEN** Claude Code 配置该 MCP server 后提问 FGV100 相关代码问题
- **THEN** 工具返回相关符号源码与调用关系，agent 可继续追问历史（log/diff 工具）

#### Scenario: 项目过滤
- **WHEN** 检索工具指定 project 参数为不存在的项目
- **THEN** 返回明确"项目不存在"与可用项目列表提示

### Requirement: MCP 鉴权
MCP 访问 SHALL 使用 personal access token 鉴权（用户级生成/吊销，库内只存 hash）；token 权限等同该用户 Web 权限（user 不可触发管理操作）；无有效 token 的连接 SHALL 被拒绝。

#### Scenario: token 校验
- **WHEN** 连接携带无效或已吊销 token
- **THEN** 拒绝服务并返回明确鉴权错误

#### Scenario: 权限等同
- **WHEN** user 角色 token 调用仅 admin 可用的工具（如触发同步）
- **THEN** 拒绝执行（该类工具不注册或返回权限错误）

```
