# TASK-005 ai-qa-and-mcp

> 本页是历史归档的登记页；完整原文见 `../res/TASK-005/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-005 |
| 日期 | 2026-09-21 |
| 状态 | 已完成（已归档） |
| 模块 | worker/api |
| 来源 | `openspec/changes/archive/2026-09-21-ai-qa-and-mcp` |
| 证据 | `任务列表/res/TASK-005/` |

## 概要

检索解决"找得到"，但新人和跨模块协作更需要"问得出"——用自然语言理解陌生代码（如"FGV100 视频流初始化在哪？怎么调用的？"）。同时，知识库应反向服务 AI 工具：通过 MCP 让 Claude Code 等直接查询全部产品线代码与历史，团队在编码现场即享知识库。

## 范围

- 检索先行的 RAG 问答：codegraph 检索（buildContext/符号查询）组装上下文 → 内网 LLM 流式回答；prompt 约束"仅基于给定上下文"；回答附统一格式定位链接
- 上下文预算控制（默认 8k token 截断，符号源码优先）与问答缓存（同问题+同 revision 窗口）
- LLM 不可用时降级为纯检索结果列表，不影响其他功能
- MCP Server（@modelcontextprotocol/sdk）：暴露检索（explore/符号/调用链）、SVN log/diff、项目元信息三类能力；personal access token 鉴权
- 问答页面：会话式 UI、来源引用可点开到代码浏览器

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
