# Brainstorm Summary

- Change: svn-weak-mtls-compat
- Date: 2026-09-28

## 确认的技术方案

用户从 tweak 升级为 full（扩围：上传原始 RC2 p12 自动兼容），并在三个候选方案中拍板**方案二：api 上传时转换**：

- 新模块 `packages/svn-client/src/p12.ts`：单一入口 `prepareClientCertP12(buf, password)` → `{buffer, converted}`。probe（`openssl pkcs12 -info` 默认读 → modern；默认失败 + `-legacy` 成功 → RC2 → 两步转换 `-legacy -nodes` 解 bundle → Node 拆 PEM 块 → `-export` 重打包 AES-256 → 出口再 probe 自证；双双失败 → P12Error）。
- api `buildCredBlob` 集成：存转换后 AES；抛错 → 400「客户端证书 p12 无法读取：密码错误或文件损坏」；converted 时审计 `{op:'p12-convert'}`（无材料）；openssl ENOENT → 降级 pass-through（warn，不挡上传）。函数异步化。
- 镜像：Dockerfile.node 运行段 `apk add openssl`（三服务同镜像一次到位）。
- 存量 fgv100 原始 RC2 不迁移：管理端重传一次原始 p12（api 自动转），dev 手工 AES 版作废。
- 已落地部分（0c6fa3a + e371788）：豁免 `other`、SECLEVEL=0 compose、六服务 restart——继续有效，是同一 change 的组成。

## 关键取舍与风险

- 方案二固有：库内不保留原件（管理员始终有发证原件）；存量 RC2 需重传一次（用户已知并接受）。
- 不做物化层转换（方案一）与双端兜底（方案三）——YAGNI。
- 设计期已实测（node:22-alpine + `apk add openssl`，OpenSSL 3.5.8）：legacy.so 随包；`-export -legacy` 从 PEM 生成 RC2 fixture 可用；probe 三态语义正确；两步转换闭环默认 provider 可读。
- openssl 3.x 小版本差异风险由 build 期容器冒烟兜底。

## 测试策略

`p12.spec.ts`：CLI 生成自签证书 + RC2/AES fixture（无真实凭据，skipIf 无 openssl/legacy）；用例=probe 三态、转换闭环、密码保持、argv 脱敏。api 单测 mock helper 三态（直存/转换+审计/400）。build 期容器冒烟。服务器 E2E：重传原始 p12 → 同步 → watch。

## Spec Patch

`svn-project-import` 增 delta spec：ADDED Requirement「弱加密客户端证书（RC2）上传兼容」，场景=上传 RC2+对密码→接受转 AES；错密码→400；损坏/非 p12→400。
