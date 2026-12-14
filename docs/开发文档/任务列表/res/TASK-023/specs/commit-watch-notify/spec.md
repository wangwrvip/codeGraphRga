# commit-watch-notify Delta

## MODIFIED Requirements

### Requirement: 聚合通知与订阅
通知 SHALL 按同步批次聚合（一次同步的多个 revision 合并为一条消息）、按订阅过滤（项目级 + 路径 pattern）；渠道支持企微自建应用/钉钉/邮件（服务端渠道能力保留，恢复启用不要求后端改动）；用户自服务投递地址的配置面 SHALL 只渲染当前启用面内的渠道输入——渠道在服务端未启用（项目渠道表无 enabled 行）时，对应输入框不渲染；SHALL 支持夜间静默时段（同步失败告警不受静默限制）；LLM commit 摘要失败时降级为原始 message。

#### Scenario: 聚合防轰炸
- **WHEN** 一次同步拉到 5 个新 revision
- **THEN** 订阅者只收到一条聚合通知，包含 5 个 revision 概要

#### Scenario: 路径订阅
- **WHEN** 用户仅订阅 fgv100 项目的 `app/video/` 路径
- **THEN** 其他路径的提交不通知该用户

#### Scenario: 未启用渠道的输入框隐藏
- **WHEN** 企微/钉钉渠道在服务端未启用（无 enabled 渠道行），订阅设置页打开
- **THEN** 「投递地址」区只渲染邮箱输入，不提供企微/钉钉地址输入框；用户已存的企微/钉钉地址不展示、不删除；站内信投递不受影响
