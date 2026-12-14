# TASK-003 web-kb-platform-foundation

> 本页是历史归档的登记页；完整原文见 `../res/TASK-003/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-003 |
| 日期 | 2026-09-17 |
| 状态 | 已完成（已归档） |
| 模块 | web |
| 来源 | `openspec/changes/archive/2026-09-17-web-kb-platform-foundation` |
| 证据 | `任务列表/res/TASK-003/` |

## 概要

底座 change（setup-product-kb-import-fgv100）验证了目录规范与索引价值，但导入靠手工命令、无状态可视、无权限控制。平台需要数据驱动的管理端：管理员在 Web 上创建产品/项目/SVN 地址并触发导入，同步状态可监控——这是检索、评审、通知等所有用户侧能力的前置。

## 范围

- 建立 pnpm monorepo：`apps/{api,worker,web}`、`packages/{shared,svn-client,codegraph-client}`
- docker-compose 编排 api/worker/web/postgres/redis 一键部署
- NestJS REST API + BullMQ 任务队列骨架（svn-sync / index 任务）
- 两级鉴权：用户名密码 + bcrypt + httpOnly session；personal access token 预留
- 管理端页面：产品/项目/SVN 地址 CRUD、导入触发、同步状态监控（svn update 结果/索引进度/失败原因）
- 数据模型：products / projects / users / sync_events；SVN 凭据按项目独立（用户名/密码/可选自签 CA 或客户端证书，支持多项目多账号），创建项目录入 SVN 地址时同表单采集，AES-256-GCM 加密存储，主密钥环境变量注入
- codegraph 以 npm 库（@colbymchenry/codegraph）嵌入 worker：导入即建索引

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
