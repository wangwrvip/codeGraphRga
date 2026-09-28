# tasks: svn-weak-mtls-compat

## 1. svn-client 豁免补齐（tweak 期已落地）

- [x] 1.1 `packages/svn-client/src/args.ts`：`BASE_SVN_FLAGS` 的 `--trust-server-cert-failures` 追加 `,other`，注释补充安全留痕（等于服务端证书校验全豁免，内网只读同步客户端可接受；依据服务器容器实测 E230001 含 `other reason(s)`，`not-yet-valid` 未出现故不加）
- [x] 1.2 `packages/svn-client/src/args.spec.ts`：同步断言豁免列表为 `unknown-ca,cn-mismatch,expired,other`，跑该包单测确认通过

## 2. 容器 SECLEVEL=0 与 restart 策略（tweak 期已落地）

- [x] 2.1 新增 `ops/openssl-seclevel0.cnf`（`CipherString = DEFAULT@SECLEVEL=0`，注释写明适用对象=跑 svn 的 api/worker/mcp、代价=放宽 TLS 套件、回滚=删挂载）
- [x] 2.2 `ops/docker-compose.yml`：api/worker/mcp 加 `OPENSSL_CONF=/etc/kb/openssl-seclevel0.cnf` 环境变量（常量，非插值）+ `./openssl-seclevel0.cnf:/etc/kb/openssl-seclevel0.cnf:ro` 卷；六服务全部补 `restart: unless-stopped`

## 3. p12 转换模块（扩围，方案二）

- [x] 3.1 新增 `packages/svn-client/src/p12.ts`：`P12Error`（统一文案不细分原因）+ `prepareClientCertP12(p12, password)` 异步单入口——默认 probe（`openssl pkcs12 -info` 无 `-legacy`）→ legacy probe → 两步转换（`-legacy -nodes` 解 bundle → Node 拆 PEM 块 → `-export` 重打包 AES-256）→ 出口默认 probe 自证；全程 mkdtemp tmpfs + finally 删除；spawn 细节（`LC_ALL=C.UTF-8`、10s 超时 SIGKILL、`-passin/-passout` argv 脱敏，错误对象只带 stderr 截断与脱敏后命令串）按 Design Doc §3.1
- [x] 3.2 新增 `packages/svn-client/src/p12.spec.ts`：`beforeAll` 用 openssl CLI 生成自签证书（CN=kbtest、哑密码）+ RC2（`-export -legacy`）与 AES 两个 fixture（无真实凭据）；用例=modern 直通（converted:false）、legacy 判定+转换闭环（转换件默认可读、密码保持、证书保留）、错密码 P12Error、垃圾字节 P12Error、argv 脱敏；`describe.skipIf` + 检测放 beforeAll（vitest 2.1.9 教训）；从仓库根跑（vitest config 在根）

## 4. api 上传链集成（扩围，方案二）

- [x] 4.1 `apps/api/src/projects/projects.service.ts`：`buildCredBlob` 中 `clientCertP12Base64` 存在时解码 → `prepareClientCertP12` → 存转换后 AES base64；函数异步化（调用方本就 async）；`P12Error` → 400「客户端证书 p12 无法读取：密码错误或文件损坏」；`converted===true` 时上传审计 detail 增 `{op:'p12-convert'}`（白名单、无材料）；spawn ENOENT 降级 pass-through（warn 日志、原样入库）；回显/掩码/`has_client_cert` 零改
- [x] 4.2 api 侧单测：mock p12 helper 三态（直存 / 转换+审计 / 抛错→400），断言入库 blob 为转换件、审计 detail 白名单；api 全量单测回归确认异步化无漂移

## 5. 镜像与容器冒烟（扩围，方案二）

- [x] 5.1 `ops/Dockerfile.node` 运行段：`apk add --no-cache subversion` → `apk add --no-cache subversion openssl`（legacy.so 随包；三服务同镜像一次到位；构建段不加）
- [x] 5.2 容器冒烟：构建 `Dockerfile.node` 镜像后在容器内跑一遍 probe/两步转换（含 `OPENSSL_CONF` 指向 SECLEVEL=0 conf 的环境，实证 conf 不影响 `openssl pkcs12` provider 行为）；测后清理容器内测试 p12 产物

## 6. runbook 与终验

- [x] 6.1 `docs/kb-platform/server-deploy-runbook.md`：§9 按方案二定案重写——四层根因链（①平台已自动转换②③平台已修复④服务器侧录入）、修正部署根为 `~/work/codeGraphRga`、补 B 迭代首跑实录与 restart 策略说明、手工两步法配方降级为"平台自动转换"的背景说明；服务器侧操作清单改为"重传**原始** p12（api 自动转 AES）+ 确认 Basic 账密 → 触发重新同步"
- [ ] 6.2 全量单测 + `pnpm -r build` 确认绿，`docker compose config` 校验 compose 语法
