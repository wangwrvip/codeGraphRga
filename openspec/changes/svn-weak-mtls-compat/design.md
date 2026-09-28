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
