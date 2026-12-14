## Why

底座 change（setup-product-kb-import-fgv100）验证了目录规范与索引价值，但导入靠手工命令、无状态可视、无权限控制。平台需要数据驱动的管理端：管理员在 Web 上创建产品/项目/SVN 地址并触发导入，同步状态可监控——这是检索、评审、通知等所有用户侧能力的前置。

## What Changes

- 建立 pnpm monorepo：`apps/{api,worker,web}`、`packages/{shared,svn-client,codegraph-client}`
- docker-compose 编排 api/worker/web/postgres/redis 一键部署
- NestJS REST API + BullMQ 任务队列骨架（svn-sync / index 任务）
- 两级鉴权：用户名密码 + bcrypt + httpOnly session；personal access token 预留
- 管理端页面：产品/项目/SVN 地址 CRUD、导入触发、同步状态监控（svn update 结果/索引进度/失败原因）
- 数据模型：products / projects / users / sync_events；SVN 凭据按项目独立（用户名/密码/可选自签 CA 或客户端证书，支持多项目多账号），创建项目录入 SVN 地址时同表单采集，AES-256-GCM 加密存储，主密钥环境变量注入
- codegraph 以 npm 库（@colbymchenry/codegraph）嵌入 worker：导入即建索引

## Capabilities

### New Capabilities
- `kb-admin-management`: 管理端能力——产品/项目/SVN 地址的 CRUD、导入触发、同步状态监控与失败告警
- `kb-auth-credentials`: 鉴权与凭据安全——两级角色（admin/user）、session 鉴权、SVN 凭据加密存储与掩码返回
- `kb-sync-pipeline`: 同步管道——svn checkout/update 任务化（BullMQ 加锁防并发）、codegraph 嵌入式索引、sync_events 全程审计

### Modified Capabilities

（无）

## Impact

- 新增 monorepo 代码结构（apps/、packages/、ops/）与 docker-compose
- 新增 PostgreSQL/Redis 运行依赖
- products/ 数据区由平台接管写入（svn checkout/update 为唯一来源，平台对产品代码只读原则确立）
- 依赖 change 1 的目录规范与索引策略；FGV100 作为首个被管理端注册的项目
