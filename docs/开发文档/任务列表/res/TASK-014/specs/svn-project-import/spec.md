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
