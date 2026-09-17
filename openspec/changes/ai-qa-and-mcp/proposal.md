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
