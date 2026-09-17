## 1. Monorepo 与编排

- [x] 1.1 pnpm workspace 脚手架：apps/{api,worker,web}、packages/{shared,svn-client,codegraph-client}、tsconfig/eslint 基线
- [x] 1.2 docker-compose：postgres/redis/api/worker/web（nginx），健康检查与环境变量注入（KB_MASTER_KEY）
- [x] 1.3 CI 冒烟：compose up 后 api 健康检查通过、worker 连上队列

## 2. 数据模型与鉴权

- [x] 2.1 TypeORM/Prisma 迁移：products / projects（含加密凭据字段与 status/index_status）/ users / sync_events
- [x] 2.2 凭据加密模块（AES-256-GCM）+ 主密钥缺失时启动失败的保护测试
- [x] 2.3 鉴权模块：登录、bcrypt、httpOnly session、admin/user 守卫、首个 admin 引导
- [ ] 2.4 权限与掩码测试：user 访问管理接口 403、凭据 API 只回掩码

## 3. 同步管道

- [x] 3.1 packages/svn-client：info/checkout/update/log/diff 封装（自签证书与凭据参数、超时与错误分类）+ 单测（mock 命令输出）
- [x] 3.2 packages/codegraph-client：CodeGraph.init/indexAll/status 封装 + 单测
- [x] 3.3 BullMQ svn-sync 任务：jobId 加锁、退避重试 3 次、失败置 error、sync_events 审计（含凭据解密记录）
- [x] 3.4 导入后自动建索引；索引失败与 svn 状态解耦，提供重建索引入口
- [ ] 3.5 集成测试：临时 svnadmin 仓库跑通 checkout→索引→update 全链路

## 4. 管理端 API 与前端

- [ ] 4.1 管理端 REST：产品/项目 CRUD（slug 校验）、导入/同步触发（返回 jobId）、状态与 sync_events 查询
- [ ] 4.2 前端：登录页、产品/项目管理页、项目详情（状态面板 + 触发导入 + 同步历史 + 重建索引）
- [ ] 4.3 状态轮询/SSE 展示任务进度

## 5. 验证与收尾

- [ ] 5.1 用 FGV100 SVN 地址（见 change 1 产物）走管理端完成注册-导入-索引闭环实测
- [ ] 5.2 E2E：管理员建项目→导入→error 注入→告警与重试→恢复
- [ ] 5.3 文档：部署手册（compose、主密钥、代理）、架构速览更新
