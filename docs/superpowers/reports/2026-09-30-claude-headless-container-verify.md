# 验证报告：claude-headless-container

- **change**: claude-headless-container（tweak）
- **验证模式**: full（`comet state scale` 判定：5 tasks > 3 且 17 文件 > 8）
- **基线区间**: `8960264..HEAD`（bound base_ref 89602644a303a3623b3823c3bf3ce7a21b915ae9）
- **验证时间**: 2026-09-30（本会话新鲜运行，非沿用旧输出）
- **verify_failures**: 0

## 摘要记分卡

| 维度 | 状态 |
| --- | --- |
| Completeness（完整性） | 5/5 tasks `[x]`；无 delta spec（tweak 可选产物，未创建 → spec 覆盖检查 N/A） |
| Correctness（正确性） | design.md 5 节决策全部有对应实现与新鲜证据；proposal 目标 4/4 满足 |
| Coherence（一致性） | 与仓库惯例一致（compose 注释风格、deploy.md 变量表「读取方」列、docs 追加位置）；无矛盾 |

**结论：全部通过，可归档。** 无 CRITICAL / WARNING 问题；1 条 SUGGESTION（见下）。

## 逐项证据（当次实测）

### Completeness

1. tasks.md 5/5 勾选（Read 复核 + `openspec instructions apply` progress `5/5, remaining 0`）。
2. 提交区间改动 17 文件 = 4 个实现文件（`ops/Dockerfile.node` +4、`ops/docker-compose.yml` +16/-5、`docs/kb-platform/ai-engine-setup.md` ±26、`docs/kb-platform/deploy.md` +6）+ change 目录产物与 Comet 状态文件 + `.comet/current-change.json`。**无任何 `apps/`、`packages/` 文件**——与「worker 代码零改动」的非目标承诺一致。

### Correctness（对照 design.md 五节）

| design 决策 | 实现证据（新鲜） |
| --- | --- |
| §1 镜像钉版本装 CLI | `Dockerfile.node` 运行段 `RUN npm i -g @anthropic-ai/claude-code@2.1.285`；镜像 `ops-worker:latest (4aa52a3ce85d)` 容器内实跑 `claude --version` → **`2.1.285 (Claude Code)`**（musl 兼容性顺带证实：纯 JS 分发无 glibc 问题） |
| §2 六变量 YAML merge 透传 | compose worker 段 `<<: *appenv` + 六个 `${VAR:-}` 插值；`docker compose --env-file .env -f ops/docker-compose.yml --profile full config -q` → **exit 0**（worker 带 profile，须 `--profile full` 才展开） |
| §3 探测/降级零改动 | 区间 diff 无 `apps/worker/src/ai/` 文件；`EngineRegistry`/`ClaudeHeadlessReviewer`/`ai-review.processor` 未动 |
| §4 文档口径 | `ai-engine-setup.md` §一「容器内启用（实验性）」、§4.1「镜像已内置」、§4.2 六变量占位符块 +「配齐才启用」警告、300s 上限说明；`deploy.md` 变量表 +6 行（ANTHROPIC_AUTH_TOKEN/BASE_URL/三档 MODEL/API_TIMEOUT_MS，均标注读取方=worker） |
| §5 验证口径 | build exit 0（build 证据已 record-check）；容器内 `--version` 本次复跑通过；两部署包 md5 复核与 build 阶段记录**逐字节一致** |

proposal 目标对照：镜像可用 ✅ / 参数全 `.env` 可配置 ✅ / 文档同步含 E2BIG 保留（§7.2 原文未删）✅ / 部署产物重打 ✅。非目标守住：零 TS 改动、api/mcp/web 三镜像未重建（app 包回灌 load 四镜像 ID 与 build 阶段一致）。

### 安全检查

- **泄漏令牌未落任何产物**：`git diff <base>...HEAD -- ops/ docs/ | grep sk-3H9x` 无匹配；工作区 `grep -rn sk-3H9x ops/ docs/kb-platform/` 无匹配。文档示例全部占位符（`<中转站令牌>`/`<中转IP>`/`<映射模型>`）。
- 认证不进镜像层（Dockerfile 注释明示，compose 运行期透传）。
- `.env` 未回显；无新增 unsafe 操作。

### 部署产物（task 5 复核）

| 包 | md5（当次复算） | 大小 |
| --- | --- | --- |
| `kb-app-images-20260930.tar.gz` | `2a742c1a32794da2f17101b3b9f06e01` | 561,615,570 B |
| `kb-deploy-bundle-20260930.tar.gz` | `7846798787ae591925bc838c2a576808` | 133,222 B |

与 build 阶段出具的 md5 一致（包未再变动）。

## 测试与构建说明

本 change 改动面为 Dockerfile/compose/docs，**不含任何 TS 源码**（区间 diff 为证），`pnpm -r build` / `pnpm test:unit` 的输入面未被触及（deploy.md 2026-09-19 基线仍有效）；构建类验证由**镜像真实构建**替代（build 阶段 `docker build ops-worker` exit 0 已 record-check，容器内 CLI 可执行 + 曾带 dev 中转 env 真调 `claude -p` 冒烟通过）。

## 跳过项及原因

| 检查 | 原因 |
| --- | --- |
| delta spec 场景覆盖 / spec 漂移 | 本 change 未创建 delta spec（tweak 可选产物；改动为部署面，无 spec 验收场景变化） |
| `docs/superpowers/specs/` Design Doc 一致性 | tweak 预设不产 Superpowers Design Doc；对照物为 change 目录 `design.md`（已完成上表五节对照） |
| 自动代码审查 | `review_mode: off`（tweak 默认；纯部署面零代码 diff，无审查输入面；安全项由令牌 grep 补强） |

## SUGGESTION（不阻塞归档）

- design.md §4 末句「服务器部署 runbook 的重打包/升级断面如有镜像内容描述需同步」：`deploy.md` 已登记变量表，但镜像内容描述（约 +百 MB）未单列——现有「拓扑」节不描述镜像体积，无需追加；留作交付备注即可。

## 交付侧待办（非本验证阻塞项，归档后执行）

1. 两包传服务器（用户已自行升过 0930 旧包，**worker 镜像已变，须重传 561MB 版**）。
2. 服务器 `.env` 追加六变量（用户 192.168.9.77 组值 + 真实令牌；chmod 600）。
3. `docker load` + `up -d --force-recreate worker`；验收 = claude-headless 重新初审走通 `[ai] 初审开始 → 初审完成`。
4. **换证**：中转 sk- 令牌（已泄漏进聊天记录）与既有的 p12/Basic 密码。
