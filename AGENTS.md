<comet-ambient-resume>
<!-- Managed by Comet. Edits inside this block may be replaced by comet init/update. -->
<!-- Contract: comet.resume_probe.v2 -->

## Comet Ambient Resume

在这个仓库中，开始处理需要改动或调查的任务前，如果可能存在活跃 Comet workflow，把当前用户请求传入只读探针：`comet resume-probe . --stdin --json`。

- 如果用户通过宿主明确调用任意 Comet Skill（例如 `@comet`、`/comet`、`@comet-native` 或 `/comet-hotfix`），显式调用优先于本恢复协议；不要运行 resume probe，直接进入被调用的 Skill。
- 只信任返回的 `workflow`、`skill` 和 `entrySource`；它们只由项目配置或无配置兼容回退决定。不得扫描或切换另一套 workflow。
- 如果 probe 返回 `auto_resume`，简短说明选中的 active change，并进入 `nextCommand` 指向的永久入口。不要把状态命令当作恢复入口直接推进。
- 如果 probe 返回 `ask_user`，只问一个简短问题并等待用户回复。
- 如果当前请求未明确调用 Comet Skill，且 probe 返回 `out_of_scope` 或 `none`，不要进入 Comet workflow。
- 如果配置或状态无效且没有 `nextCommand`，停止并报告原因；不要猜测另一个 workflow。
- 不能只因为存在 active change 就把无关任务挂到该 change。Native 的未提交改动由 Native 入口检查，不由探针自动归因。
</comet-ambient-resume>

## 产品知识库速览

- `products/<产品>/<项目>/` 是代码数据区，**只读**：只允许 `svn update`/`svn cleanup` 等工作副本维护操作，禁止手工修改其中代码（查询/分析/重构建议一律以只读方式给出）。
- 根索引排除整个 `products/`：在仓库根查询**查不到**产品代码符号，属预期。查产品代码必须显式指定项目目录——CLI 加 `-p <项目目录>`（例：`codegraph explore -p products/surveillance/fgv100 "<符号>"`），MCP `codegraph_explore` 传 `projectPath`。
- 现有项目：`products/surveillance/fgv100`。目录/命名规范、导入与索引维护方式见根 `README.md` 与 `docs/knowledge-base/`。
### 平台基座速览（apps/ packages/ ops/）

- pnpm monorepo：`apps/api`（NestJS，dev 端口见 .env `KB_API_PORT`，容器内恒 3000；鉴权/管理 REST）、`apps/worker`（BullMQ 消费者，队列 svn-sync）、`apps/web`（Vue3 管理端 :5173，dev 代理 /api）；`packages/{shared,db,svn-client,codegraph-client}`。
- 启动：dev=`pnpm dev:pg && pnpm migrate && pnpm dev:api + pnpm dev:worker`；全栈=`docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`；冒烟=`API_URL=http://127.0.0.1:<端口> pnpm smoke`；测试=`pnpm test:unit` / `KB_IT=1 pnpm test:int`。
- 安全语义：SVN 凭据 AES-256-GCM（api 加密/worker 解密）、API 只回掩码、主密钥 `KB_MASTER_KEY` 缺失且有密文则拒启；products/ 数据区只读原则不变，工作副本路径仍为 `products/<产品>/<项目>/`。

