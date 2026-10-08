# browse-file-head-call 验证报告（verify，light 模式）

- 日期：2026-10-08；分支 feature/20260929/web-ui-refresh（bound_branch 一致）
- hotfix 预设（build_mode=direct / tdd_mode=direct / review_mode=off）；无 delta spec
- verify_mode：scale 自动评估误判 full（14 文件含 9 个 change 元数据/状态文件），按覆盖机制改为 **light**——实质代码改动 2 文件 +7/−1

## 检查项结论（light 模式 6 项）

| # | 检查项 | 结论 |
|---|---|---|
| 1 | tasks.md 全部任务 `[x]` | PASS — 3/3 |
| 2 | 改动文件与 tasks 一致 | PASS — `729b8d8...HEAD` 实质改动仅 `apps/web/src/views/BrowseView.vue`（+1/−1）与 `project-browse-wiring.spec.ts`（+6），与任务描述逐项对应 |
| 3 | 编译通过 | PASS — `vue-tsc --noEmit` exit 0；`pnpm build`（vite 生产构建）exit 0（7.57s） |
| 4 | 相关测试通过 | PASS — 新断言 RED（裸插值失败）→ 修复后 GREEN；project-browse-wiring.spec 33/33；web 全量 17 文件 240/240 全绿 |
| 5 | 无明显安全问题 | PASS — 单行模板插值补调用括号，无新增 unsafe 操作/密钥/输入面 |
| 6 | 代码审查策略 | review_mode=off 跳过自动代码审查。理由：hotfix 预设默认；单行模板修复且 RED→GREEN 断言钉住行为，无正确性/安全/边界判断面 |

## 根因消除证据

- 修复：`BrowseView.vue:31` `{{ routePath }}` → `{{ routePath() }}`
- 根因消除检查：源码裸 `{{ routePath }}` 零匹配（grep exit 1）；wiring 断言 `not.toMatch(/\{\{ routePath \}\}/)` 持续钉住
- RED→GREEN：新断言先失败于裸插值（1 failed | 32 passed），补括号后 33/33 通过——失败原因对应本 bug 而非环境

## 交付

- ops-web 镜像已重打（带代理 build-arg，docker compose build web 成功）：新镜像 `84291e5363c4`
- 交付包已更新：`kb-app-images-20261008.tar.gz` **561,615,351 字节** md5 `b61689dfbae3d585e3416a1c6f2a169d`（四镜像：api 8146c25506b9 / worker 1f82ad140a80 / mcp f55b1ceabb0c / **web 84291e5363c4**；gzip CRC 通过）
- deploy bundle 无需重打（ops/ 与 docs/ 零改动）；服务器仅需重传镜像包 + `docker load` + `force-recreate web`（本次无新迁移）

## 最终评估

无 CRITICAL、无 WARNING。6 项检查全 PASS，RED→GREEN 证据链完整，生产构建与全量单测通过。**验证通过，可进入归档。**
