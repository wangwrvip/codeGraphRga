# mcp-access Specification

## Purpose
TBD - created by archiving change ai-qa-and-mcp. Update Purpose after archive.
## Requirements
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

