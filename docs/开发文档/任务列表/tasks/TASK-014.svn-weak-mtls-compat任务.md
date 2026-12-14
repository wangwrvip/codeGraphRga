# TASK-014 proposal: svn-weak-mtls-compat

> 本页是历史归档的登记页；完整原文见 `../res/TASK-014/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-014 |
| 日期 | 2026-09-28 |
| 状态 | 已完成（已归档） |
| 模块 | worker/svn-client |
| 来源 | `openspec/changes/archive/2026-09-28-svn-weak-mtls-compat` |
| 证据 | `任务列表/res/TASK-014/` |

## 概要

平台部署到服务器后，fgv100（四 Faith SVN，`192.168.7.208`）项目同步全部失败：容器内 svn 1.14 + openssl 3 对该服务器的弱证书 mTLS 链路握手不过。已在服务器容器内完成四层根因拆解并实测打通（`svn info` 返回 Revision 4163）：① 客户端 p12 为 RC2-40 老加密（openssl 3 默认 provider 读不出，需转换 AES 版重传）；② 服务器证书 RSA1024/RSA-MD5/2021 过期/CN 不匹配，现有豁免列表缺 `other`；③ TLS 弱套件层必须 `SECLEVEL=0`（容器内不带则 E120171）；④ mTLS 之上还有 HTTP Basic 层（平台 SvnAuth 结构本就同存，无需改码）。dev 机一直"看起来正常"纯因宿主 svn 1.9.3 + `~/.subversion` 缓存了两层凭据。

## 范围

- `packages/svn-client` `BASE_SVN_FLAGS` 的 `--trust-server-cert-failures` 豁免列表追加 `other`（弱算法类失败落此；`not-yet-valid` 未在实测错误中出现，不加）+ 单测与注释（安全留痕：等于服务端证书校验全豁免，内网只读同步客户端可接受）。
- 新增 `ops/openssl-seclevel0.cnf`：`CipherString = DEFAULT@SECLEVEL=0` 的 openssl 配置（注释写明适用对象与代价）。
- `ops/docker-compose.yml`：api/worker/mcp 三服务（都跑 svn 命令）挂载该 conf（`:ro`）+ 环境变量 `OPENSSL_CONF`；全部六服务补 `restart: unless-stopped`（服务器曾用 `docker update` 热挂，但 B 迭代 `force-recreate` 会重置，必须进 compose 才能持久）。
- **（扩围，full 升级）上传原始 RC2 p12 自动兼容**：新模块 `packages/svn-client/src/p12.ts`（probe + 两步转 AES + 出口自证）；api `buildCredBlob` 上传时检测转换、错密码/损坏 400 拒绝（替代纯 base64 回读校验）、openssl 缺失降级 pass-through；`Dockerfile.node` 运行段加 openssl CLI。存量 fgv100 原始 RC2 由管理端重传一次解决（api 自动转换）。
- `docs/kb-platform/server-deploy-runbook.md` §9 按完整四层根因链与自动转换定案重写，并修正部署根实为 `~/work/codeGraphRga`、补 B 迭代首跑实录与 restart 策略说明。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
