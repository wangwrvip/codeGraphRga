# Comet Design Handoff

- Change: svn-weak-mtls-compat
- Phase: design
- Mode: compact
- Context hash: 3a0e7d3f8dc8b49d557c587135bdd525be2f5483843ae4fe067ebdf3e38ea904

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/svn-weak-mtls-compat/proposal.md

- Source: openspec/changes/svn-weak-mtls-compat/proposal.md
- Lines: 1-33
- SHA256: 7ed9c3733b7fb6d4889ce819ea2508a4f3f0deed33ebe4787fc5f9340792c1e0

```md
# proposal: svn-weak-mtls-compat

## Why

平台部署到服务器后，fgv100（四 Faith SVN，`192.168.7.208`）项目同步全部失败：容器内 svn 1.14 + openssl 3 对该服务器的弱证书 mTLS 链路握手不过。已在服务器容器内完成四层根因拆解并实测打通（`svn info` 返回 Revision 4163）：① 客户端 p12 为 RC2-40 老加密（openssl 3 默认 provider 读不出，需转换 AES 版重传）；② 服务器证书 RSA1024/RSA-MD5/2021 过期/CN 不匹配，现有豁免列表缺 `other`；③ TLS 弱套件层必须 `SECLEVEL=0`（容器内不带则 E120171）；④ mTLS 之上还有 HTTP Basic 层（平台 SvnAuth 结构本就同存，无需改码）。dev 机一直"看起来正常"纯因宿主 svn 1.9.3 + `~/.subversion` 缓存了两层凭据。

本 change 落地其中需要进代码/配置的两件（豁免补 `other`、容器 SECLEVEL=0 与 restart 策略），并修正 runbook 的根因记录；p12 换 AES 版与 Basic 账密补录属服务器管理端操作，不在本 change 内。

## What Changes

- `packages/svn-client` `BASE_SVN_FLAGS` 的 `--trust-server-cert-failures` 豁免列表追加 `other`（弱算法类失败落此；`not-yet-valid` 未在实测错误中出现，不加）+ 单测与注释（安全留痕：等于服务端证书校验全豁免，内网只读同步客户端可接受）。
- 新增 `ops/openssl-seclevel0.cnf`：`CipherString = DEFAULT@SECLEVEL=0` 的 openssl 配置（注释写明适用对象与代价）。
- `ops/docker-compose.yml`：api/worker/mcp 三服务（都跑 svn 命令）挂载该 conf（`:ro`）+ 环境变量 `OPENSSL_CONF`；全部六服务补 `restart: unless-stopped`（服务器曾用 `docker update` 热挂，但 B 迭代 `force-recreate` 会重置，必须进 compose 才能持久）。
- **（扩围，full 升级）上传原始 RC2 p12 自动兼容**：新模块 `packages/svn-client/src/p12.ts`（probe + 两步转 AES + 出口自证）；api `buildCredBlob` 上传时检测转换、错密码/损坏 400 拒绝（替代纯 base64 回读校验）、openssl 缺失降级 pass-through；`Dockerfile.node` 运行段加 openssl CLI。存量 fgv100 原始 RC2 由管理端重传一次解决（api 自动转换）。
- `docs/kb-platform/server-deploy-runbook.md` §9 按完整四层根因链与自动转换定案重写，并修正部署根实为 `~/work/codeGraphRga`、补 B 迭代首跑实录与 restart 策略说明。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `svn-project-import`：新增「弱加密客户端证书（RC2）上传兼容」验收场景——上传期探测/转换/拒绝语义（delta spec 见 `specs/svn-project-import/spec.md`）。

## Impact

- 代码：`packages/svn-client/src/args.ts`（1 行 + 注释）、`packages/svn-client/src/args.spec.ts`（断言同步）；新增 `packages/svn-client/src/p12.ts` + `p12.spec.ts`；`apps/api/src/projects/projects.service.ts`（buildCredBlob 异步化 + 转换/校验集成 + 上传审计标记）。
- 部署面：`ops/openssl-seclevel0.cnf`（新文件）、`ops/docker-compose.yml`（三服务 env+卷、六服务 restart）、`ops/Dockerfile.node`（运行段 apk add openssl）。
- 文档：`docs/kb-platform/server-deploy-runbook.md`（§9 重写 + 部署根修正）。
- 安全权衡：`other` 豁免 + SECLEVEL=0 使容器内 svn 接受弱证书/弱套件——平台本就以 `--trust-server-cert-failures` 非交互豁免（unknown-ca/cn-mismatch/expired 已在），本次补齐弱算法类；数据面为内网只读同步（svn update/log/diff），不承载写入与认证信任，风险可接受并在代码注释与 runbook 留痕。p12 转换在 api 容器 tmpfs 进行、argv 脱敏、审计不含材料。
- 交付后服务器侧动作（非本 change）：B 迭代 load 新镜像 → `up -d --force-recreate` → 管理端重传**原始** p12 + 确认 Basic 账密 → 触发重新同步。

```

## openspec/changes/svn-weak-mtls-compat/design.md

- Source: openspec/changes/svn-weak-mtls-compat/design.md
- Lines: 1-50
- SHA256: 2cdd67e700076a9836e7aa0539e90357c74eb9f72c7b696a5d3fb4df2d6aa872

```md
# design: svn-weak-mtls-compat

## Context

服务器容器内 svn 对 `192.168.7.208`（四 Faith 弱证书 mTLS + Basic 双层）的连接四层根因已全部实测定位（2026-09-28，容器内 `svn info` Revision 4163 全通）：

| 层 | 失败点 | 解法 | 归属 |
| --- | --- | --- | --- |
| ① 客户端证书容器 | 老 p12 是 RC2-40（`pbeWithSHA1And40BitRC2-CBC`），openssl 3 默认 provider 读不出 | **api 上传时自动转 AES-256**（扩围后入本 change；原方案"dev 手工两步法转 AES 重传"降级为设计验证手段） | **本 change**（p12.ts + api + 镜像） |
| ② 服务端证书校验 | RSA1024 / RSA-MD5 / 2021 过期 / CN 不匹配；实测 E230001 错误含 `expired + cn-mismatch + other reason(s)` | 豁免列表补 `other` | **本 change**（args.ts，已提交 0c6fa3a） |
| ③ TLS 握手套件 | 弱套件被 openssl 3 默认 SECLEVEL 拒（E120171） | `OPENSSL_CONF` 指向 `CipherString=DEFAULT@SECLEVEL=0` | **本 change**（compose + conf，已提交 e371788） |
| ④ HTTP Basic | mTLS 过后服务器仍要账密（E215004） | 项目凭据录入 Basic 账密 | 平台 SvnAuth 本就支持（无码改） |

> 扩围说明：本 change 原为 tweak（②③+restart+runbook），任务 1.x/2.x 已落地；用户拍板"上传原始 RC2 p12 自动兼容"扩围（命中质变信号：改镜像 + 跨模块），经 `preset-escalate` 升级 full。深度技术细化见 Design Doc `docs/superpowers/specs/2026-09-28-svn-weak-mtls-compat-design.md`（方案二定案），本文件只保留高层框架。

## Goals / Non-Goals

**Goals:**
- 容器内 svn（openssl 3）能连上弱证书 mTLS 服务器：豁免补 `other` + 三服务 SECLEVEL=0。
- 管理端可直接上传发证原件（RC2-40 p12）：api 上传时检测老加密并自动转 AES-256 入库，顺带获得上传期密码校验（错密码/损坏 400 拒绝）。
- restart 策略进 compose，`force-recreate` 不再丢失开机自启。
- runbook §9 从"三条候选路"改为已破案的完整根因链与操作定案。

**Non-Goals:**
- 不做物化层转换（svn-client `run()` 内转换）与双端兜底——方案选型见 Design Doc §2（用户拍板方案二：上传时转换）。
- 不迁移存量数据：fgv100 现存库中的原始 RC2 由管理端**重传一次**解决；库内不保留原件。
- 不改 SvnAuth/凭据存储结构与 DB schema——仍是单 cred blob。
- 不加 `not-yet-valid` 豁免（实测错误未出现该项，最小改动匹配证据）。
- 管理端重传 p12 / 补 Basic 账密 / 触发重同步：服务器侧操作，交付后执行。

## Decisions

1. **豁免只追加 `other`，写死在 `BASE_SVN_FLAGS`**——所有 svn 调用共享同一豁免面，与现有 `unknown-ca,cn-mismatch,expired` 同位；不做成项目级可配置（YAGNI，且弱服务器是环境事实不是项目差异）。注释写明"等于服务端证书校验全豁免"的安全留痕。
2. **SECLEVEL=0 走 `OPENSSL_CONF` 环境变量 + 仓库内 conf 文件挂载**，而非改镜像——openssl 行为由环境变量驱动，conf 随 compose 走可审计、可回滚（删挂载即恢复默认）。挂载点 `/etc/kb/openssl-seclevel0.cnf`，`:ro`。只挂 api/worker/mcp（唯一跑 svn 命令的三个服务；web/postgres/redis 无需）。
3. **`OPENSSL_CONF` 用 compose 常量**（同 `KB_MCP_PORT` 容器内端口惯例），不走 `${VAR:-}` 插值——它不是部署差异项，不该进 `.env` 白名单。
4. **`restart: unless-stopped` 写进全部六服务**——替代服务器上手工 `docker update`；`no`（默认）与 `always` 之间选 `unless-stopped`：维护时手工 stop 不被拉起，宿主重启后自启。
5. **RC2 p12 兼容选方案二（api 上传时转换）**——三案（物化层转换 / 上传时转换 / 双端兜底）中用户拍板：库内恒现代 AES 格式、worker/svn-client 物化段零改、上传即知密码对错；代价（存量重传一次、原件不入库）已知接受。转换知识收口在新模块 `packages/svn-client/src/p12.ts`（单入口 `prepareClientCertP12`：默认 probe → legacy probe → 两步转 AES → 出口自证），api `buildCredBlob` 集成，openssl CLI 缺失降级 pass-through。详细设计见 Design Doc §3。
6. **runbook §9 重写为定案形态**：四层根因链 + 平台侧已修复项（含自动转换）+ 服务器侧操作清单（重传**原始** p12、Basic 账密、重同步验证命令），并修正部署根为 `~/work/codeGraphRga`（实际部署位置，非规划期假设的 `/opt/kb-platform`）。

## Risks / Trade-offs

- [豁免 `other` = 服务端证书校验进一步放松（弱算法/未知失败类型也放行）] → 平台定位是内网只读同步客户端（svn update/log/diff，不写仓库、不依赖服务器身份做授权决策），且现有豁免已含 unknown-ca/cn-mismatch/expired；代码注释 + runbook 双留痕，证书升级后可一行回退。
- [SECLEVEL=0 放宽 TLS 套件] → 仅影响三个跑 svn 的容器、仅对弱服务器必需；conf 文件注释写明代价；未来证书升级后删挂载即恢复默认安全级。
- [方案二固有：存量 RC2 需重传一次、库内不保留原件] → 管理员手里始终有发证原件，重传一次可接受；回滚安全（转换只在上传路径，库中 AES 件旧代码同样可读）。
- [api 容器 `OPENSSL_CONF` 与 p12 转换的交互] → conf 只设 TLS `CipherString`，不影响 `openssl pkcs12` provider 行为；build 期容器冒烟实证（同 conf 环境下跑转换）。
- [runbook 与实际部署根不一致（/opt/kb-platform vs ~/work/codeGraphRga）] → 本 change 修正文档为实际值，避免后来者按错误路径操作。

## Migration Plan

B 方式标准迭代（runbook §7）：dev 构建（带代理 build-arg）→ save → scp → 服务器 load →（无新迁移，跳过迁移步）→ `up -d --force-recreate` → 管理端重传**原始** p12（api 自动转 AES）+ 补 Basic 账密 → 触发重新同步验证。回滚 = load 旧镜像 + force-recreate（豁免与 conf 均无持久化状态；转换只在上传路径，库中已转 AES 件对旧代码同样可读）。

```

## openspec/changes/svn-weak-mtls-compat/tasks.md

- Source: openspec/changes/svn-weak-mtls-compat/tasks.md
- Lines: 1-31
- SHA256: 43cadb9060a810e14af129120ada6ea4ffb53554747a456a55fcbb034a9d4d04

```md
# tasks: svn-weak-mtls-compat

## 1. svn-client 豁免补齐（tweak 期已落地）

- [x] 1.1 `packages/svn-client/src/args.ts`：`BASE_SVN_FLAGS` 的 `--trust-server-cert-failures` 追加 `,other`，注释补充安全留痕（等于服务端证书校验全豁免，内网只读同步客户端可接受；依据服务器容器实测 E230001 含 `other reason(s)`，`not-yet-valid` 未出现故不加）
- [x] 1.2 `packages/svn-client/src/args.spec.ts`：同步断言豁免列表为 `unknown-ca,cn-mismatch,expired,other`，跑该包单测确认通过

## 2. 容器 SECLEVEL=0 与 restart 策略（tweak 期已落地）

- [x] 2.1 新增 `ops/openssl-seclevel0.cnf`（`CipherString = DEFAULT@SECLEVEL=0`，注释写明适用对象=跑 svn 的 api/worker/mcp、代价=放宽 TLS 套件、回滚=删挂载）
- [x] 2.2 `ops/docker-compose.yml`：api/worker/mcp 加 `OPENSSL_CONF=/etc/kb/openssl-seclevel0.cnf` 环境变量（常量，非插值）+ `./openssl-seclevel0.cnf:/etc/kb/openssl-seclevel0.cnf:ro` 卷；六服务全部补 `restart: unless-stopped`

## 3. p12 转换模块（扩围，方案二）

- [ ] 3.1 新增 `packages/svn-client/src/p12.ts`：`P12Error`（统一文案不细分原因）+ `prepareClientCertP12(p12, password)` 异步单入口——默认 probe（`openssl pkcs12 -info` 无 `-legacy`）→ legacy probe → 两步转换（`-legacy -nodes` 解 bundle → Node 拆 PEM 块 → `-export` 重打包 AES-256）→ 出口默认 probe 自证；全程 mkdtemp tmpfs + finally 删除；spawn 细节（`LC_ALL=C.UTF-8`、10s 超时 SIGKILL、`-passin/-passout` argv 脱敏，错误对象只带 stderr 截断与脱敏后命令串）按 Design Doc §3.1
- [ ] 3.2 新增 `packages/svn-client/src/p12.spec.ts`：`beforeAll` 用 openssl CLI 生成自签证书（CN=kbtest、哑密码）+ RC2（`-export -legacy`）与 AES 两个 fixture（无真实凭据）；用例=modern 直通（converted:false）、legacy 判定+转换闭环（转换件默认可读、密码保持、证书保留）、错密码 P12Error、垃圾字节 P12Error、argv 脱敏；`describe.skipIf` + 检测放 beforeAll（vitest 2.1.9 教训）；从仓库根跑（vitest config 在根）

## 4. api 上传链集成（扩围，方案二）

- [ ] 4.1 `apps/api/src/projects/projects.service.ts`：`buildCredBlob` 中 `clientCertP12Base64` 存在时解码 → `prepareClientCertP12` → 存转换后 AES base64；函数异步化（调用方本就 async）；`P12Error` → 400「客户端证书 p12 无法读取：密码错误或文件损坏」；`converted===true` 时上传审计 detail 增 `{op:'p12-convert'}`（白名单、无材料）；spawn ENOENT 降级 pass-through（warn 日志、原样入库）；回显/掩码/`has_client_cert` 零改
- [ ] 4.2 api 侧单测：mock p12 helper 三态（直存 / 转换+审计 / 抛错→400），断言入库 blob 为转换件、审计 detail 白名单；api 全量单测回归确认异步化无漂移

## 5. 镜像与容器冒烟（扩围，方案二）

- [ ] 5.1 `ops/Dockerfile.node` 运行段：`apk add --no-cache subversion` → `apk add --no-cache subversion openssl`（legacy.so 随包；三服务同镜像一次到位；构建段不加）
- [ ] 5.2 容器冒烟：构建 `Dockerfile.node` 镜像后在容器内跑一遍 probe/两步转换（含 `OPENSSL_CONF` 指向 SECLEVEL=0 conf 的环境，实证 conf 不影响 `openssl pkcs12` provider 行为）；测后清理容器内测试 p12 产物

## 6. runbook 与终验

- [ ] 6.1 `docs/kb-platform/server-deploy-runbook.md`：§9 按方案二定案重写——四层根因链（①平台已自动转换②③平台已修复④服务器侧录入）、修正部署根为 `~/work/codeGraphRga`、补 B 迭代首跑实录与 restart 策略说明、手工两步法配方降级为"平台自动转换"的背景说明；服务器侧操作清单改为"重传**原始** p12（api 自动转 AES）+ 确认 Basic 账密 → 触发重新同步"
- [ ] 6.2 全量单测 + `pnpm -r build` 确认绿，`docker compose config` 校验 compose 语法

```

## openspec/changes/svn-weak-mtls-compat/specs/svn-project-import/spec.md

- Source: openspec/changes/svn-weak-mtls-compat/specs/svn-project-import/spec.md
- Lines: 1-21
- SHA256: 0fa090d95f68361265c53468cc3b7fbbe9548a75d09135302ddab90bf113d7af

```md
## ADDED Requirements

### Requirement: 弱加密客户端证书（RC2）上传兼容

项目凭据中的客户端证书 p12（mTLS）SHALL 支持直接上传老式弱加密容器：api 在入库前 SHALL 对 p12 做可读性探测——现代加密（openssl 3 默认 provider 可读）原样存储；老式 RC2 加密（需 legacy provider）自动转换为 AES-256 后存储，转换对管理员透明（回显口径不变，仍为「已配置客户端证书」）。p12 密码错误或文件损坏时上传 SHALL 被拒绝并返回统一错误（不细分原因）。运行环境缺少 openssl CLI 时 SHALL 降级为原样存储（不阻塞上传，维持既有「上传不深检」语义）。

#### Scenario: 上传老式 RC2 p12（正确密码）

- **WHEN** 管理员上传四 Faith 发行的 RC2-40 加密成员证书 p12 及其正确密码
- **THEN** 上传成功，库中凭据 blob 存储转换为 AES-256 后的 p12，项目回显 `has_client_cert=true`
- **AND** 使用该凭据的 svn 同步（配合证书豁免与 SECLEVEL=0）可正常完成

#### Scenario: p12 密码错误

- **WHEN** 管理员上传 p12 但密码不匹配
- **THEN** 上传被拒绝（400），返回统一文案「客户端证书 p12 无法读取：密码错误或文件损坏」，不区分密码错误与文件损坏

#### Scenario: 非 p12 或损坏文件

- **WHEN** 上传的 `clientCertP12Base64` 解码后不是合法 PKCS#12 容器
- **THEN** 上传被拒绝（400），与密码错误同一文案

```
