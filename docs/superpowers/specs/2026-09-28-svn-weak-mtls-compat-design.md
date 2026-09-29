---
comet_change: svn-weak-mtls-compat
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-28-svn-weak-mtls-compat
status: final
---

# svn-weak-mtls-compat 技术设计（tweak 扩围升级 full 版）

## 0. 背景与已落地部分

fgv100（四 Faith SVN `192.168.7.208`）在服务器容器内同步失败的四层根因链已于 2026-09-28 全部实测定位（容器内 `svn info` Revision 4163 全通）：

| 层 | 失败点 | 解法 | 状态 |
| --- | --- | --- | --- |
| ① 客户端证书容器 | 成员 p12 为 RC2-40（`pbeWithSHA1And40BitRC2-CBC`），openssl 3 默认 provider 读不出 | **本设计**：api 上传时自动转 AES-256 | 待实现 |
| ② 服务端证书校验 | RSA1024 / RSA-MD5 / 过期 / CN 不匹配（E230001 含 `other reason(s)`） | 豁免列表补 `other` | 已提交 `0c6fa3a` |
| ③ TLS 握手套件 | 弱套件被 SECLEVEL=1 拒（E120171） | `OPENSSL_CONF` 指向 SECLEVEL=0 conf | 已提交 `e371788` |
| ④ HTTP Basic | mTLS 过后仍要账密（E215004） | 项目凭据录入 Basic 账密 | 数据结构已有，服务器侧录入 |

原 tweak 范围（②③+restart 策略+runbook）已完成任务 1.x/2.x；用户拍板扩围①（上传原始 p12 自动兼容），按升级判定转入 full 流程补本 Design Doc。

## 1. 目标 / 非目标

**目标**：管理端直接上传发证原件（RC2-40 p12）即可——api 检测老加密、自动转 AES-256 入库；顺带获得上传期密码校验（错密码 400 拒绝，替代现行的纯 base64 回读校验）。

**非目标**：
- 不做物化层转换（方案一：svn-client `run()` 内转换）与双端兜底（方案三）——用户已选方案二。
- 不迁移存量数据：fgv100 现存库中的原始 RC2 由管理端**重传一次**解决（api 自动转换）。
- 不改 DB 结构（仍是单 cred blob：`{username,password,caPem,clientCertP12Base64,clientCertPassword}`）。
- 不加 `not-yet-valid` 豁免（实测错误未出现该项）。
- 库内不保留原件（方案二固有取舍：管理员手里始终有发证原件，平台存「可用形态」即可）。

## 2. 方案选型（用户拍板：方案二）

| | 方案一：物化层转换 | **方案二：上传时转换（选定）** | 方案三：双端 |
| --- | --- | --- | --- |
| 转换位置 | svn-client `run()` 写 tmpfs 前 | api `buildCredBlob` 入库前 | 两处 |
| 存量 RC2 | 免重传直接可用 | **需重传一次** | 免重传 |
| 库内形态 | 原件 | **恒为现代 AES** | AES |
| 代码面 | svn-client + 镜像 | svn-client helper + api + 镜像 | 翻倍 |
| worker/svn-client | 改 | **零改** | 改 |

选方案二的理由（用户确认）：库内永远现代格式、worker 侧零感知、上传即知密码对错；代价（存量重传一次、原件不入库）已知并接受。

**设计期实测证据**（`node:22-alpine` + `apk add openssl`，OpenSSL 3.5.8，2026-09-28）：
- `legacy.so` 随 `openssl` 包安装（`/usr/lib/ossl-modules/legacy.so`）；
- `openssl pkcs12 -export -legacy -inkey … -in …`（PEM 输入）可生成 RC2 fixture（2373 字节）——单测 fixture 的生成路径成立；
- probe 语义：默认 provider 读 RC2 失败 / `-legacy`+对密码 exit 0 / `-legacy`+错密码失败；
- 两步转换闭环：`-legacy -nodes` 解 bundle → 拆 PEM → `-export` 重打包 → 默认 provider exit 0 可读。

## 3. 详细设计

### 3.1 新模块 `packages/svn-client/src/p12.ts`

```typescript
export class P12Error extends Error {}   // 密码错 / 非 p12 / 损坏 / 转换失败（统一文案，不细分原因）
export async function prepareClientCertP12(
  p12: Buffer, password: string | undefined,
): Promise<{ buffer: Buffer; converted: boolean }>;
```

流程：
1. **probe**：写 p12 入 `mkdtemp` tmpfs → `openssl pkcs12 -info -in f -passin pass:<pw> -noout`（无 `-legacy`）。exit 0 → 返回 `{buffer: 原件, converted: false}`。
2. 默认读失败 → 加 `-legacy` 再 probe。exit 0 → 判定老加密，进入转换；仍失败 → `P12Error`。
3. **两步转换**（openssl 3.0 CLI 的 `-legacy -export`（p12 输入重打包）有已知 bug，故必须两步）：
   - `openssl pkcs12 -legacy -in f -passin pass:<pw> -nodes -out bundle.pem`；
   - Node 内按 `BEGIN/END` 块扫描拆分：第一个 `PRIVATE KEY` 块为 key；`CERTIFICATE` 块数组首者为实体证书、其余为链；
   - `openssl pkcs12 -export -inkey key.pem -in cert.pem [-certfile chain.pem] -name kb-client -passout pass:<pw> -out aes.p12`（openssl 3 默认输出即 AES-256/SHA-256）。
4. **出口自证**：对 aes.p12 再跑一次默认 probe（防御转换损坏）；通过才返回 `{buffer, converted: true}`，否则 `P12Error`。
5. `finally` 删 tmpdir（同 svn-client `run()` 物化段惯例）。

spawn 细节：`LC_ALL=C.UTF-8`、10s 超时 SIGKILL、argv 中 `-passin`/`-passout` 的值在构造错误命令串时脱敏（沿用 `maskArgForLog` 同款规则：`--password` 后值盖 `***`、`pass:` 前缀段掩码）；错误对象只带 stderr 截断与脱敏后命令串。

### 3.2 api 上传链集成（`apps/api/src/projects/projects.service.ts`）

- `buildCredBlob` 中 `clientCertP12Base64` 存在时：base64 解码 → `prepareClientCertP12` → **存转换后 AES 的 base64**。函数由同步变异步（`create`/`update` handler 本就 async，顺藤 await）。
- `P12Error` → 400，文案「客户端证书 p12 无法读取：密码错误或文件损坏」（不细分原因，防探测）。
- `converted === true` → 上传审计 detail 增 `{op:'p12-convert'}`（不含任何凭据材料，遵守审计白名单纪律）。
- **openssl CLI 缺失（spawn ENOENT）→ 降级 pass-through**：warn 日志、原样入库（维持现行「上传不深检」语义，失败留给同步期暴露）——弱环境不挡上传，服务器/开发机均有 openssl 故正常运行路径不触发。
- 回显/掩码/`has_client_cert` 布尔逻辑零改。

### 3.3 镜像（`ops/Dockerfile.node` 运行段）

`RUN apk add --no-cache subversion openssl`（原仅 subversion）。api/worker/mcp 三服务共用此镜像，一次加全。**不**在构建段加——转换只发生在运行期 api。

### 3.4 已落地部分（引用，不重复设计）

- `BASE_SVN_FLAGS` 豁免 `unknown-ca,cn-mismatch,expired,other`（`packages/svn-client/src/args.ts`，含安全留痕注释+单测）。
- `ops/openssl-seclevel0.cnf` + compose 三服务 `OPENSSL_CONF` env + `:ro` 卷 + 六服务 `restart: unless-stopped`。

注意：api 容器进程自身的 `OPENSSL_CONF` 指向 SECLEVEL=0 conf，但该 conf 只设 TLS `CipherString`，不影响 `openssl pkcs12` 的 provider 行为（`-legacy` 显式激活 legacy provider）；实现时在容器冒烟里以同一 conf 环境跑一遍转换以实证。

## 4. 错误处理与降级

| 情形 | 行为 |
| --- | --- |
| p12 为现代 AES | 原样入库，`converted:false`，零转换开销（一次 probe spawn，毫秒级） |
| p12 为 RC2 + 对密码 | 转换后入库，审计 `p12-convert` |
| p12 密码错 / 非 p12 / 损坏 | 400 拒绝上传（统一文案） |
| 转换后自证失败 | 400 拒绝（P12Error） |
| openssl CLI 缺失 | pass-through + warn（旧行为） |
| 存量库内 RC2（未重传） | api 不触碰；同步期仍失败（现状不变），重传后修复 |

## 5. 安全考量

- 密码经 argv 传递为 openssl CLI 既有约束（同 svn `--password` 惯例）；错误命令串与日志一律脱敏，**密码绝不落错误对象/审计/日志**。
- 中间文件（p12 原件、bundle.pem、key.pem、aes.p12）全部在 tmpfs `mkdtemp` 目录，`finally` 删除。
- 400 文案不细分「密码错」与「文件坏」，避免向已登录的管理端之外的路径泄露探测面。
- 测试 fixture 用自签测试证书（`CN=kbtest`）与哑密码，**绝不**使用真实凭据；真实 p12 密码与 Basic 密码已进聊天记录，交付后按流程换证（本设计与 runbook 均不落这两个值）。

## 6. 测试策略

- `packages/svn-client/src/p12.spec.ts`：`beforeAll` 用 openssl CLI 生成自签证书 → 导出 RC2（`-export -legacy`）与 AES 两个 fixture。用例：modern probe 直通；legacy 判定+转换闭环（转换件默认可读、密码保持、证书保留）；错密码 → P12Error；垃圾字节 → P12Error；argv 脱敏断言。`describe.skipIf(无 openssl 或 legacy 不可用)`（沿用 vitest 2.1.9 下 beforeAll 内做检测的既有教训：skipIf 的 describe 体收集期会执行，检测放 beforeAll）。
- api 侧单测：mock p12 helper 三态（直存 / 转换+审计 / 抛错→400），断言入库 blob 为转换件、审计 detail 白名单。
- build 期容器冒烟：镜像构建后在容器内跑 probe/转换一遍（含 `OPENSSL_CONF` 指向 SECLEVEL=0 conf 的环境）。
- 服务器 E2E（交付后）：管理端重传**原始** p12 + Basic 账密 → 触发同步 → watch 起来 → `svn info` 链路复核。

## 7. 交付与回滚

- B 方式标准迭代：dev 构建（带代理 build-arg）→ save → scp → load →（无新迁移）→ `up -d --force-recreate` → 管理端重传原始 p12 → 触发同步。
- 回滚：load 旧镜像 + force-recreate 即可——转换只发生在 api 上传路径，库中已转换的 AES 件对旧代码同样可读（旧代码本就直接物化 base64 blob），无持久化状态需要逆转。

## 8. 风险与缓解

- [alpine openssl 小版本差异（3.5.8 实测 vs 服务器实际构建版本）] → build 期容器冒烟兜底；probe/转换语义在 3.x 线稳定。
- [多证书链 p12 的拆分正确性（首证书=实体、其余=链）] → 单测 fixture 为单证书；带链真实件由服务器 E2E 覆盖（fgv100 原件含 2 证书，dev 手工两步法已验证同拆分算法）。
- [api 上传链异步化引入的行为漂移] → 仅 `buildCredBlob` 内部变异步，对外接口签名不变；api 全量单测回归。
