# Tasks

- [x] 1.1 新增根 `.dockerignore`（排除清单与理由见 design §3，注释随文件）
- [x] 1.2 实测验证：一次性最小 docker build 确认 context 传输量 <100M、`.env`/`.envbak`/`products` 未进 context、COPY 依赖根文件（`pnpm-lock.yaml`/`.npmrc`/`tsconfig.base.json` 等）未被误排；验证后清理临时镜像
- [x] 1.3 提交（`tweak: 补 .dockerignore（部署前置：build context 瘦身 + 密钥防线）`）
