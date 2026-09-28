# design: svn-weak-mtls-compat

## Context

服务器容器内 svn 对 `192.168.7.208`（四 Faith 弱证书 mTLS + Basic 双层）的连接四层根因已全部实测定位（2026-09-28，容器内 `svn info` Revision 4163 全通）：

| 层 | 失败点 | 解法 | 归属 |
| --- | --- | --- | --- |
| ① 客户端证书容器 | 老 p12 是 RC2-40（`pbeWithSHA1And40BitRC2-CBC`），openssl 3 默认 provider 读不出 | 两步法转 AES-256 版重传平台 | 服务器管理端操作（非本 change） |
| ② 服务端证书校验 | RSA1024 / RSA-MD5 / 2021 过期 / CN 不匹配；实测 E230001 错误含 `expired + cn-mismatch + other reason(s)` | 豁免列表补 `other` | **本 change**（args.ts） |
| ③ TLS 握手套件 | 弱套件被 openssl 3 默认 SECLEVEL 拒（E120171） | `OPENSSL_CONF` 指向 `CipherString=DEFAULT@SECLEVEL=0` | **本 change**（compose + conf） |
| ④ HTTP Basic | mTLS 过后服务器仍要账密（E215004） | 项目凭据录入 Basic 账密 | 平台 SvnAuth 本就支持（无码改） |

当前 `BASE_SVN_FLAGS`（`packages/svn-client/src/args.ts`）豁免为 `unknown-ca,cn-mismatch,expired`；compose 无 `OPENSSL_CONF`、无 `restart` 策略（服务器靠 `docker update --restart unless-stopped` 热挂，B 迭代 `force-recreate` 会重置回 compose 默认）。

## Goals / Non-Goals

**Goals:**
- 容器内 svn（openssl 3）能连上弱证书 mTLS 服务器：豁免补 `other` + 三服务 SECLEVEL=0。
- restart 策略进 compose，`force-recreate` 不再丢失开机自启。
- runbook §9 从"三条候选路"改为已破案的完整根因链与操作定案。

**Non-Goals:**
- 不做 legacy provider（RC2 p12 的容器内读取）——用"转换 AES 版重传"替代，容器零改动。
- 不改 SvnAuth/凭据存储——Basic 层数据结构已存在。
- 不加 `not-yet-valid` 豁免（实测错误未出现该项，最小改动匹配证据）。
- 管理端换 p12 / 补 Basic 账密 / 触发重同步：服务器侧操作，交付后执行。

## Decisions

1. **豁免只追加 `other`，写死在 `BASE_SVN_FLAGS`**——所有 svn 调用共享同一豁免面，与现有 `unknown-ca,cn-mismatch,expired` 同位；不做成项目级可配置（YAGNI，且弱服务器是环境事实不是项目差异）。注释写明"等于服务端证书校验全豁免"的安全留痕。
2. **SECLEVEL=0 走 `OPENSSL_CONF` 环境变量 + 仓库内 conf 文件挂载**，而非改镜像——openssl 行为由环境变量驱动，conf 随 compose 走可审计、可回滚（删挂载即恢复默认）。挂载点 `/etc/kb/openssl-seclevel0.cnf`，`:ro`。只挂 api/worker/mcp（唯一跑 svn 命令的三个服务；web/postgres/redis 无需）。
3. **`OPENSSL_CONF` 用 compose 常量**（同 `KB_MCP_PORT` 容器内端口惯例），不走 `${VAR:-}` 插值——它不是部署差异项，不该进 `.env` 白名单。
4. **`restart: unless-stopped` 写进全部六服务**——替代服务器上手工 `docker update`；`no`（默认）与 `always` 之间选 `unless-stopped`：维护时手工 stop 不被拉起，宿主重启后自启。
5. **runbook §9 重写为定案形态**：四层根因链 + 平台侧已修复项 + 服务器侧操作清单（换 AES p12、Basic 账密、重同步验证命令），并修正部署根为 `~/work/codeGraphRga`（实际部署位置，非规划期假设的 `/opt/kb-platform`）。

## Risks / Trade-offs

- [豁免 `other` = 服务端证书校验进一步放松（弱算法/未知失败类型也放行）] → 平台定位是内网只读同步客户端（svn update/log/diff，不写仓库、不依赖服务器身份做授权决策），且现有豁免已含 unknown-ca/cn-mismatch/expired；代码注释 + runbook 双留痕，证书升级后可一行回退。
- [SECLEVEL=0 放宽 TLS 套件] → 仅影响三个跑 svn 的容器、仅对弱服务器必需；conf 文件注释写明代价；未来证书升级后删挂载即恢复默认安全级。
- [runbook 与实际部署根不一致（/opt/kb-platform vs ~/work/codeGraphRga）] → 本 change 修正文档为实际值，避免后来者按错误路径操作。

## Migration Plan

B 方式标准迭代（runbook §7）：dev 构建（带代理 build-arg）→ save → scp → 服务器 load →（无新迁移，跳过迁移步）→ `up -d --force-recreate` → 管理端换 AES p12 + 补 Basic 账密 → 触发重新同步验证。回滚 = load 旧镜像 + force-recreate（豁免与 conf 均无持久化状态）。
