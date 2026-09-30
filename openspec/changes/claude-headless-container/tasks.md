# 任务

- [x] 1. `ops/Dockerfile.node` 运行段装 claude CLI（`npm i -g @anthropic-ai/claude-code@<钉版本>`，构建期代理沿用）
- [x] 2. `ops/docker-compose.yml` worker 服务 env 白名单透传 `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_BASE_URL`/三档 `ANTHROPIC_DEFAULT_*_MODEL`/`API_TIMEOUT_MS`（YAML merge `*appenv`，值全部来自 `.env`，缺省空）
- [x] 3. `docs/kb-platform/ai-engine-setup.md` §四容器化口径（含「配齐才启用」与 spawn 300s 上限说明）+ `docs/kb-platform/deploy.md` 变量表登记（占位符示例）
- [x] 4. 重建 ops-worker 镜像并验证：build exit 0 + 容器内 `claude --version` 可执行
- [ ] 5. 重打 app 镜像包与 deploy bundle（compose/docs 有变动），md5 与内件抽查回灌验证
