# Brainstorm Summary

- Change: web-kb-platform-foundation
- Date: 2026-09-17

## 确认的技术方案

- ORM 定案 TypeORM（@nestjs/typeorm，装饰器实体；迁移用 typeorm migration，dev 首启允许 synchronize）。
- Monorepo：pnpm workspaces（corepack enable 启用），apps/{api,worker,web} + packages/{shared,svn-client,codegraph-client} + ops/。
- 运行拓扑：dev 时 compose 只起 pg+redis，api/worker 本地 node 热迭代；交付 compose 全栈五服务。
- 数据模型 7 表：users/products/projects/sync_events/commits/sessions（PG 存 session，redis 专职 BullMQ）；projects 含 AES-256-GCM 密文三元组（enc/iv/tag）+ 可选加密证书字段。
- 鉴权：bcrypt(12)+httpOnly cookie+PG session；Roles 守卫两级；首个 admin 由 KB_ADMIN_USER/PASSWORD 环境变量幂等 seed。主密钥 KB_MASTER_KEY 缺失且有加密数据时拒启。
- 凭据流：api 只加密不解密；worker 用前解密、临时参数用完即删、解密写 sync_events(kind=cred) 审计；API 只回掩码。
- 同步管道：BullMQ jobId=project:{id}:sync 幂等去重，attempts 3 指数退避；链路 解密→svn checkout/update→codegraph indexAll→commits 入库→状态回写，逐步审计；svn 参数统一 --trust-server-cert-failures unknown-ca --non-interactive，timeout 600s。
- 管理端三页（登录/项目列表+详情/产品管理），状态 5s 轮询（SSE 留给 change 5）。
- FGV100 兼容：同 URL 已有工作副本与 .codegraph 时提示接管/跳过，不重复 checkout；已有索引标 ready。

## 关键取舍与风险

- sessions 入 PG（小并发、少运维心智）vs redis——选 PG。
- codegraph npm 库与 CLI daemon 写冲突：worker 禁用 watch；已有索引跳过重建。
- 证书上传：仅 admin、≤100KB、PEM 校验、加密存储不落明文。
- TypeORM synchronize 生产禁用，迁移正式化。
- checkout 长任务：接口只返回 jobId，进度走 sync_events。

## 测试策略

vitest 单测（加解密/命令组装/错误分类/幂等/守卫矩阵）+ 集成（真实 PG/Redis 容器 + svnadmin 临时仓库）+ E2E 手动脚本（compose 全栈、FGV100 真实导入闭环含接管提示）。

## Spec Patch

无。
