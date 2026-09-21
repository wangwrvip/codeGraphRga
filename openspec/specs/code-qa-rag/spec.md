# code-qa-rag Specification

## Purpose
TBD - created by archiving change ai-qa-and-mcp. Update Purpose after archive.
## Requirements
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

