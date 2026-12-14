## 1. LLM 适配层

- [x] 1.1 packages/llm-client：内网 LLM OpenAI 兼容适配（chat + SSE 流式）+ 超时/重试/降级策略 + 冒烟测试

## 2. 问答服务与前端

- [x] 2.1 问答流水线：codegraph 检索（buildContext+符号）→ 优先级组装（8k 预算截断）→ prompt 约束生成
- [x] 2.2 引用锚点校验（回答符号必须命中检索结果，未命中剥离并标注）+ qa_cache（hash(问题+project+revision)）
- [x] 2.3 SSE 问答端点 + 降级三级（重试→纯检索→未找到）
- [x] 2.4 前端问答页：会话 UI、流式渲染、来源引用定位链接、缓存/降级标注

## 3. MCP Server

- [x] 3.1 独立 mcp 进程骨架（@modelcontextprotocol/sdk，stdio/端口）+ PAT 鉴权中间件 + 审计/限流（3.1 鉴权/限流 T11 落地勾选；审计 detail 由 3.2/T12 落）
- [x] 3.2 三工具实现：kb_explore（符号/调用链/影响面）、kb_svn_history（log/diff）、kb_projects（元信息）；与 api 共享 service 层抽取
- [x] 3.3 compose 接入 mcp 服务项 + 健康检查

## 4. 验证与收尾

- [x] 4.1 Claude Code 实测接入：本会话/新会话配置 MCP 后完成 FGV100 代码问答与历史查询（claude mcp add/list/remove + headless 三问实测：kb_explore/kb_svn_history/kb_projects 均触发；证据=docs/kb-platform/e2e-ai-qa-and-mcp.md §4）
- [x] 4.2 E2E：问答缓存命中、LLM 故障降级、MCP 无效 token 拒绝、user 权限边界（缓存命中/401 吊销即时 401/refs+impact 补证=同文档 §4.3/§5/§6 运行期；LLM 故障降级未自然触发（LLM 全程健康），证据沿用 T9 int-5/6；user 权限边界=tools/list 仅三只读工具 + T12 int-1；冒烟基线仍绿=§2）
- [x] 4.3 文档：问答指南、MCP 配置说明（Claude Code 接入示例）、token 管理说明（docs/kb-platform/{qa-guide,mcp-access-setup,pat-management}.md，数字与实现逐字核对）
