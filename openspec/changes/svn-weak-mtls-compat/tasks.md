# tasks: svn-weak-mtls-compat

## 1. svn-client 豁免补齐

- [x] 1.1 `packages/svn-client/src/args.ts`：`BASE_SVN_FLAGS` 的 `--trust-server-cert-failures` 追加 `,other`，注释补充安全留痕（等于服务端证书校验全豁免，内网只读同步客户端可接受；依据服务器容器实测 E230001 含 `other reason(s)`，`not-yet-valid` 未出现故不加）
- [x] 1.2 `packages/svn-client/src/args.spec.ts`：同步断言豁免列表为 `unknown-ca,cn-mismatch,expired,other`，跑该包单测确认通过

## 2. 容器 SECLEVEL=0 与 restart 策略

- [x] 2.1 新增 `ops/openssl-seclevel0.cnf`（`CipherString = DEFAULT@SECLEVEL=0`，注释写明适用对象=跑 svn 的 api/worker/mcp、代价=放宽 TLS 套件、回滚=删挂载）
- [x] 2.2 `ops/docker-compose.yml`：api/worker/mcp 加 `OPENSSL_CONF=/etc/kb/openssl-seclevel0.cnf` 环境变量（常量，非插值）+ `./openssl-seclevel0.cnf:/etc/kb/openssl-seclevel0.cnf:ro` 卷；六服务全部补 `restart: unless-stopped`

## 3. runbook 根因链重写

- [ ] 3.1 `docs/kb-platform/server-deploy-runbook.md`：§9 按四层根因链重写为定案（RC2 p12→换 AES 版重传；弱服务端证书→平台已补 `other` 豁免；弱套件→SECLEVEL=0 已进 compose；Basic 层→项目凭据补录），修正部署根为 `~/work/codeGraphRga`，补 B 迭代首跑实录与 restart 策略说明
- [ ] 3.2 全量单测 + `pnpm -r build` 确认绿，`docker compose config` 校验 compose 语法
