# kb-platform 服务器部署 Runbook（Ubuntu 24.04）

> 生成 2026-09-28。已定决策：**D1 全新空库** · **D2 应用镜像 dev 机构建 + save/load 传入（服务器零构建、零源码）** · **D3 基础镜像 dev 机导出传入**。
> 端口定案：**api 3100 / mcp 3110 / web 8080**（宿主映射；容器内恒 3000 / 3100 / 8080）。
> 部署根：`~/work/codeGraphRga`。下文命令除注明外均在此目录执行。
> 变量全表与安全语义见 `docs/kb-platform/deploy.md`；本文只写「必填 + 本环境差异」。

## 0. 交付物与传包（dev 机 → 服务器）

三个包在 dev 机 `~/work/wangwrtest/`（**在仓库外**，刻意不污染工作区）：

| 包 | 大小 | 内容 |
| --- | --- | --- |
| `kb-base-images-20260928.tar.gz` | 254M | postgres:15 · redis:latest · nginx:alpine · node:22-alpine |
| `kb-app-images-20260928.tar.gz` | 334M | **ops-api / ops-worker / ops-mcp / ops-web 四镜像**（dev 机 2026-09-28 构建，含全部依赖、编译产物与 11 个迁移） |
| `kb-deploy-bundle-20260928.tar.gz` | 30K | `ops/`（compose、smoke 等）+ `docs/kb-platform/`（deploy.md、本文） |

源码包 `kb-platform-src-20260928.tar.gz`（3.8M）为**可选**：B 方式部署用不到，仅作应急/查阅。

```bash
# dev 机
scp ~/work/wangwrtest/kb-base-images-20260928.tar.gz \
    ~/work/wangwrtest/kb-app-images-20260928.tar.gz \
    ~/work/wangwrtest/kb-deploy-bundle-20260928.tar.gz \
    <user>@<服务器IP>:/tmp/
```

```bash
# 服务器：建数据区目录（$HOME 下无需 sudo 建目录改属主）
mkdir -p ~/work/codeGraphRga/products
cd ~/work/codeGraphRga
mv /tmp/kb-*-20260928.tar.gz .
tar xzf kb-deploy-bundle-20260928.tar.gz          # 解出 ./ops ./docs
gunzip -c kb-base-images-20260928.tar.gz | docker load
gunzip -c kb-app-images-20260928.tar.gz  | docker load
docker images | grep -E '^(ops-|postgres|redis|node|nginx)'   # 应见 8 个镜像（4 应用 + 4 基础）
```

> 镜像 tag 与 compose 的对应关系依赖 **project name = `ops`**（compose 用 `-f ops/docker-compose.yml`
> 时取 compose 文件所在目录名）。下文所有 compose 命令都保持 `-f ops/docker-compose.yml` 原样，勿改路径形式。

## 1. 环境预检

```bash
# docker（24.04：docker.io + compose v2 插件；装完重登使 docker 组生效）
command -v docker >/dev/null || sudo apt-get install -y docker.io docker-compose-v2 curl
command -v curl   >/dev/null || sudo apt-get install -y curl     # smoke 脚本依赖 curl
docker compose version            # 需 v2.x

# 端口占用（new-api 已占 3000，故 api 走 3100；pg/redis 只听 127.0.0.1）
ss -tlnp | grep -E ':(3100|3110|8080|5432|6379)\b' || echo "端口全空闲"

# 磁盘/内存（products 全量 checkout 后是 GB 级；四应用镜像解压后 ~1.7G）
df -h ~/work/codeGraphRga; free -h               # 建议 ≥50G 磁盘、≥4G 内存

# 网络可达性（服务器不构建，无需 npm 代理）
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.50.32:15721/v1/models --max-time 5   # ① LLM 端点（运行期；401/404 也算通）
ping -c 2 -W 2 192.168.7.208 && echo "SVN 可达"                                            # ② fgv100（接入阶段用，暂不通不阻塞部署）

# ③ compose 给 api/worker 钉的 DNS 上游（见 §8 第 1 条）
for d in 223.5.5.5; do ping -c1 -W2 $d >/dev/null && echo "$d 可达" || echo "$d 不可达 ⚠ 需改 ops/docker-compose.yml 的 dns:"; done
```

## 2. 写 `.env`（在 `~/work/codeGraphRga`，写完 `chmod 600`）

```bash
cp ops/.env.example .env && chmod 600 .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # KB_MASTER_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"      # KB_SESSION_SECRET
```

> 生成密钥需要 node。服务器没有 node 时，在 dev 机生成后手抄过去（两条命令在 22-alpine/任何 node ≥14 都可跑），或临时 `docker run --rm node:22-alpine node -e "…"`（镜像已 load）。

```bash
# ===== 必填（不填会拒启或行为不完整）=====
KB_MASTER_KEY=<上一步生成>        # AES-256-GCM 主密钥。丢失 = 所有 SVN 凭据密文报废，务必另存一份
KB_SESSION_SECRET=<上一步生成>
KB_PG_PASSWORD=<新强密码>         # compose 里的兜底值仅供 dev，生产必须换成新强密码
KB_ADMIN_USER=admin
KB_ADMIN_PASSWORD=<新强密码>      # users 空表时首启 seed；后续改密走管理端

# ===== 本环境差异 =====
KB_API_PORT=3100                  # new-api 占 3000。容器内恒 3000，这里只是宿主映射
KB_MCP_PORT=3110                  # 容器内恒 3100
KB_WEB_PORT=8080
KB_WEB_BASE_URL=http://<服务器IP>:8080   # 通知链接 / QA 引用绝对链接前缀；填错外链会指向 dev
KB_SVN_AUTHOR_EMAIL_DOMAIN=four-faith.com   # 评审驳回时「代码 Review 报告」邮件的规则域名（svn author 剥尾部数字+@域名直发提交者）；通过时不发任何结果通知；不配=功能关闭。发信还需项目配 email 渠道（ops/set-email-channel.sh），无渠道/失败落 admin 站内信兜底
KB_LLM_BASE_URL=http://192.168.50.32:15721
KB_LLM_API_KEY=<手工填>
KB_LLM_MODEL=glm-5.3-flash
```

> - `KB_PG_HOST/PORT/USER/DB`、`KB_REDIS_HOST/PORT` example 里已是指向容器名的默认值，保持不动。
> - **`KB_PRODUCTS_ROOT` 不要动**：compose 里是硬编码常量 `/data/products`（`docker-compose.yml:50`），
>   `.env` 的值对容器**无效**；真正决定数据区的是卷挂载 `../products:/data/products`（即 `~/work/codeGraphRga/products`）。
> - **服务器不需要 `HTTP_PROXY/HTTPS_PROXY`**：B 方式服务器不构建，运行时容器 environment 是 `KB_*` 白名单。
> - 其余 `KB_WATCH_*`、`KB_NOTIFY_*`、`KB_REVIEW_TIMEOUT_HOURS`、`KB_AI_*`、`KB_QA_*`、`KB_MCP_*`、
>   `KB_LLM_MAX_TOKENS`、`KB_CLAUDE_BINARY`、`KB_UPLOAD_ROOT`（customization-doc-upload 起）全部**可省略**：
>   compose 白名单每项都带 `${VAR:-默认}` 兜底，且默认值与 dev 完全一致（`KB_LLM_MAX_TOKENS` 只管通知摘要/QA，不影响初审——初审显式 2000×4=8000 + 300s 超时）。
>   **`KB_UPLOAD_ROOT` 尤其不要配**：容器内恒 `/data/uploads` 且由卷挂载 `../uploads:/data/uploads` 决定
>   数据落点，`.env` 改它只会让 api 写进未挂载的容器层（重建即丢）——与 `KB_PRODUCTS_ROOT` 同款陷阱。
> - `.env` 是唯一密钥落点：**不要**拷进镜像、不要进任何 tar 包、不要贴进工单或聊天。

## 3. 启动（load 的镜像直接 up，**永不加 `--build`**）

```bash
docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d
docker compose --env-file .env -f ops/docker-compose.yml --profile full ps   # 六服务全 Up
```

> - **不要加 `--build`**：服务器上没有源码，`--build` 会因 build context 缺文件而失败；
>   而且它也不会替你更新镜像——更新镜像只有 §7 的 dev 构建→save→load 一条路。
> - `postgres`/`redis` 无 profile，`api/worker/mcp/web` 在 `--profile full` 下启动。

## 4. 迁移（在 `up` 之后、验收之前；带迁移的迭代升级**必须重跑**——本轮 project-disable 即是）

**镜像运行段里没有 pnpm**（`ops/Dockerfile.node` 运行段只装 subversion + codegraph），所以不能用
`pnpm migration:run`；用镜像内 pnpm 装依赖时生成的本地 typeorm 可执行文件 + 已编译的 datasource：

```bash
docker compose --env-file .env -f ops/docker-compose.yml --profile full run --rm api \
  sh -c "cd packages/db && ./node_modules/.bin/typeorm migration:run -d dist/migrate-cli.js"
```

- `sh -c` 能替换进程命令，是因为 `api` 服务只设了 `command:`（CMD），**没有 ENTRYPOINT**。
- 期望输出：**全新库 13 行** `Migration … has been executed successfully.`（project-disable 新增
  `1760000000013-ProjectDisable` 后的迁移数）。该判据**只在全新库成立**：已升到上一版的库本轮只会输出
  **新增的 1 行**，**不能用行数反推镜像新旧**（旧镜像在全新库上是 12 行）。**可靠判据**是验收清单第 1 项的
  `select count(*) from migrations` → 13。
- **本轮（project-disable）迁移**：`1760000000013-ProjectDisable`——`projects` 加 `disabled_at` timestamptz
  （additive nullable，不新建表）。**本轮 load 新镜像后必须重跑迁移再 up**；漏跑的直接症状是
  PATCH 停用报「column does not exist」。
- **实测证据（2026-09-28）**：以同一命令形态对**全新空库**执行 → 11/11 成功、`migrations` 记录 11 条、
  public 表 **23** 张、exit 0；本次交付的 `kb-app-images-20260928.tar.gz` 内镜像已核含 11 个迁移文件。
- **镜像决定迁移**：迁移读的是*镜像内*的 `packages/db/dist`。**load 了哪个版本的镜像，就只能跑到那一步**——
  实测旧 `ops-api:latest`（构建于最近三个迁移之前）只含 8 个迁移，用它跑迁移会**静默少跑 3 个**
  （记录数 8 而非 11，不报错）。迭代升级时务必先 `load` 新镜像再跑迁移（§7）。
- 时机：api 启动时若 `users` 表为空会 seed `KB_ADMIN_USER/PASSWORD` 管理员；先 `up` 再迁移也可以
  （api 会等表存在，期间健康检查不通），迁移完成后自动恢复。

## 5. 验收清单

| # | 检查 | 命令 / 期望 |
| --- | --- | --- |
| 1 | 迁移落库 | `docker compose … exec -T postgres psql -U kb -d kb -c '\dt'` → 23 张表（`disabled_at` 是加列不建表）；`select count(*) from migrations` → 13（project-disable 起；旧镜像（ai-review-batching，2026-09-30）为 12） |
| 2 | 容器全 Up | `docker compose … --profile full ps` → postgres/redis/api/worker/mcp/web 全 Up（mcp 带 healthz 健康检查） |
| 3 | 冒烟 | `API_URL=http://127.0.0.1:3100 bash ops/smoke.sh` → `[smoke] PASS`（校验 api /health 的 pg+redis up、worker 已连队列） |
| 4 | web 登录 | 浏览器 `http://<服务器IP>:8080`，admin + 新密码登录成功 |
| 5 | MCP | `curl http://127.0.0.1:3110/healthz` → 200；管理端生成 PAT 后调用 `kb_projects` 一例 |
| 6 | 通知渠道 | 管理端配置渠道后 `POST /admin/projects/:id/channels/:kind/test` 通过 |
| 7 | 备份演练 | §6 的 `pg_dump` 跑通一次并确认文件非空 |
| 8 | 备份 cron | `ls -l /etc/cron.d/kb-backup` 存在（§6） |

## 6. 备份

```bash
# 手工演练
docker compose --env-file .env -f ops/docker-compose.yml exec -T postgres pg_dump -U kb kb | gzip > ~/work/codeGraphRga/backup/kb-$(date +%F).dump.gz
# customization-doc-upload 起：备份清单 = PG + uploads 目录（口径与不对称恢复顺序见 deploy.md「数据」）
tar -C ~/work/codeGraphRga -czf ~/work/codeGraphRga/backup/uploads-$(date +%F).tar.gz uploads
```

```bash
# cron（每日 03:00，保留 14 份）——注意 KB_MASTER_KEY 不在备份里，必须另行离线保存
mkdir -p ~/work/codeGraphRga/backup
echo '0 3 * * * cd ~/work/codeGraphRga && docker compose --env-file .env -f ops/docker-compose.yml exec -T postgres pg_dump -U kb kb | gzip > ~/work/codeGraphRga/backup/kb-$(date +\%F).dump.gz && find ~/work/codeGraphRga/backup -name "kb-*.dump.gz" -mtime +14 -delete' | sudo tee /etc/cron.d/kb-backup
```

> customization-doc-upload 起**备份清单扩 uploads 目录**：上面手工演练已加 `tar` 一行；cron 建议同步扩——
> 在同一条 cron 行的 `find` 前追加 `&& tar -C ~/work/codeGraphRga -czf ~/work/codeGraphRga/backup/uploads-$(date +\%F).tar.gz uploads`，
> 并把保留策略改成对 `uploads-*.tar.gz` 同样 `-mtime +14 -delete`。恢复演练**先 PG 后 uploads**
> （两侧丢失后果不对称，取舍依据见 deploy.md「数据」节）。

## 7. 迭代升级（B 路径：一切构建都在 dev 机）

```bash
# ① dev 机：构建 + 导出（2026-09-28 实测全量 5 分钟；依赖层未变时更快）
cd ~/work/wangwrtest/codeGraphRga
export HTTP_PROXY=http://192.168.50.32:7890 HTTPS_PROXY=http://192.168.50.32:7890
docker compose --env-file .env -f ops/docker-compose.yml --profile full build \
  --build-arg HTTP_PROXY="$HTTP_PROXY" --build-arg HTTPS_PROXY="$HTTPS_PROXY"
docker save ops-api:latest ops-worker:latest ops-mcp:latest ops-web:latest \
  | gzip > ~/work/wangwrtest/kb-app-images-$(date +%Y%m%d).tar.gz

# ② 传输 + 服务器 load（必须在新镜像 load 完成后再跑迁移！）
scp ~/work/wangwrtest/kb-app-images-<日期>.tar.gz <user>@<服务器IP>:/tmp/
ssh <user>@<服务器IP>
gunzip -c /tmp/kb-app-images-<日期>.tar.gz | docker load

# ③ 服务器：迁移（project-disable 带 1 个新迁移，本轮必跑）+ 滚动换容器
cd ~/work/codeGraphRga
docker compose --env-file .env -f ops/docker-compose.yml --profile full run --rm api \
  sh -c "cd packages/db && ./node_modules/.bin/typeorm migration:run -d dist/migrate-cli.js"
docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d    # 换用新镜像重建容器
```

> - 传输量参考：应用镜像包 gzip 后 334M。若觉得大，可只传变更的服务（`docker save ops-api …`），
>   但注意 worker/mcp 与 api 的 `COPY /app` 层内容相同、共享存储，单独传并不省多少。
> - compose 文件本身有变更时（如改 dns/ports），把 dev 机 `ops/docker-compose.yml` 一并 scp 到
>   `~/work/codeGraphRga/ops/` 覆盖即可。

> **project-disable（2026-10-16）升级要点**：本迭代带 **1 个迁移** `1760000000013-ProjectDisable`
> （`projects` 加 `disabled_at` timestamptz，additive nullable，不新建表）——③ 的迁移步**本轮必跑**，顺序 =
> **load 新镜像 → 重跑 migrate → up**；**无新增环境变量**（`KB_*` 全表与 compose 白名单均不变）；
> 漏跑的直接症状 = PATCH 停用报「column does not exist」。

> **customization-doc-upload（2026-10-27）升级要点**：本迭代带 **1 个迁移**
> `1760000000018-CustomizationDocs`（新建 `customization_docs` 表——定制上传件**元数据**，文件本体在
> uploads 卷）与 **uploads 卷挂载**同轮生效，顺序 = **服务器预建 `uploads/` 目录（定权限归属）→
> load 新镜像 → 重启栈（挂载新卷）→ migrate（0018）**：
>
> ```bash
> mkdir -p ~/work/codeGraphRga/uploads   # 必须在 up 前预建并归属部署用户：compose 对缺失的
>                                       # bind mount 源会自建 root 属主目录（归属失控，见 deploy.md）
> ```
>
> - 本轮 **compose 文件有变更**（api 增 `../uploads:/data/uploads` 挂载 + `KB_UPLOAD_ROOT` 白名单行）——
>   先把 dev 机 `ops/docker-compose.yml` scp 覆盖到 `~/work/codeGraphRga/ops/`（§7 末注）再 up；
>   nginx 的请求体上限烘焙在 ops-web 镜像内（`Dockerfile.web` COPY `ops/nginx.conf`），随新镜像生效，无需单独传。
>   **2026-10-28 起该值已由 60m 提高到 120m**（批量导入 ≤40MB 分批 + 单文件 50MB 余量，见 deploy.md）。
> - 新增环境变量**仅 `KB_UPLOAD_ROOT`**（默认 `/data/uploads`，compose 兜底已带，**通常无需写进 .env**——
>   写了反而与卷挂载脱节，同 `KB_PRODUCTS_ROOT` 陷阱，见 §2）。后续白名单轮次另增 `KB_DOC_EXT_WHITELIST`
>   （已入 compose 白名单；不配 = 内置 30 后缀，详见 deploy.md 变量表）。
> - 迁移 **down = `DROP TABLE customization_docs`**：会**清空 customization_docs 元数据行**（条目-文件关联
>   报废、下载入口消失），**物理文件留存不动**、待孤儿清扫回收（`POST /admin/uploads/sweep`，语义与
>   SweepReport 字段见 deploy.md「上传件目录与上限联动」）。漏跑 migrate 的直接症状 = 上传/列表接口
>   500「relation "customization_docs" does not exist」。
> - 备份清单自本轮起**扩 uploads 目录**（§6 已更新口径）。

> **B 迭代首跑实录（2026-09-28）**：按本节 ①→③ 流程交付——dev 机构建（带代理 build-arg）→ save → scp → 服务器 load →（该迭代无新迁移，跳过迁移步）→ `up -d --force-recreate`，六服务全部 Up；随后在容器内完成 fgv100 四层根因拆解，`svn info` 返回 Revision 4163（全链路通）。
> **restart 策略**：首部署期曾以 `docker update --restart unless-stopped` 热挂六容器，但 B 迭代 `force-recreate` 会重置该设置——已把 `restart: unless-stopped` 写进 compose（e371788），此后重建不再丢开机自启；维护时手工 stop 不会被拉起。

## 8. 两处 dev 耦合，服务器侧需复核

1. **DNS / extra_hosts 是按 dev 网络写的**：compose 给 api、worker 只设了 `dns: [223.5.5.5]`
   （2026-12-04 起移除了另一个在服务器网络不可达的公网上游；此前它会导致 worker 默认解析超时，
   而显式 `nslookup qq.com 223.5.5.5` 正常）和
   `extra_hosts: ["opencode.ai:172.65.90.20"]`（原因见 compose 注释：内嵌 DNS 对 UDP53 丢包，
   曾导致 LLM 调用偶发失败）。服务器上：若 §1 的 ③ 显示 223.5.5.5 不可达，改成服务器实际可达的上游；
   若 LLM 端点保持 IP 形态（`http://192.168.50.32:15721`）则 `extra_hosts` 一行对 LLM 无作用，
   但换域名端点时要同步更新（`getent hosts <域名>` 取新 IP）。
2. **端口暴露面**：`api 3100`、`mcp 3110`、`web 8080` 默认发布在 `0.0.0.0`（compose 里无 `127.0.0.1` 前缀），
   pg/redis 则只绑 `127.0.0.1`。若希望 api 仅本机可访问，把 `docker-compose.yml` 中对应 ports 改成
   `"127.0.0.1:${KB_API_PORT:-3000}:3000"` 形态；**mcp 若要被别的机器上的客户端使用，需保持 0.0.0.0**。

## 9. fgv100 接入（验收通过后）

### 9.1 四层根因链（2026-09-28 服务器容器内实测定位，修复后 `svn info` Revision 4163 全通）

| 层 | 失败点 | 解法 | 状态 |
| --- | --- | --- | --- |
| ① 客户端证书容器 | 成员 p12 为 RC2-40（`pbeWithSHA1And40BitRC2-CBC`），openssl 3 默认 provider 读不出 | 平台 api 上传时自动转 AES-256 | **平台已自动转换**（svn-weak-mtls-compat） |
| ② 服务端证书校验 | RSA1024 / RSA-MD5 / 2021 过期 / CN 不匹配（E230001 含 `other reason(s)`） | svn 豁免列表补 `other` | **平台已修复**（0c6fa3a） |
| ③ TLS 握手套件 | 弱套件被 SECLEVEL=1 拒（E120171） | `OPENSSL_CONF` 指向 SECLEVEL=0 conf（compose 挂载） | **平台已修复**（e371788） |
| ④ HTTP Basic | mTLS 过后服务器仍要账密（E215004） | 项目凭据录入 Basic 账密 | **服务器侧录入**（平台 SvnAuth 本就同存） |

### 9.2 服务器侧操作清单（剩余唯一动作）

1. B 迭代交付后（§7），管理端**重传原始 p12**（发证原件，RC2-40 也照传）：api 自动探测并把 RC2 转 AES-256 后入库；密码错/文件损坏会直接 400 拒绝——此时先核对发证原件与密码再重试。
2. 确认项目凭据里 SVN Basic 用户名/密码已录入（层④）。
3. 触发重新同步：管理端「立即同步」或 `POST /admin/projects/:id/sync`，随后观察 sync_events 时间线与 watch 起停。
4. 验证：容器内 svn 链路复核（同四层拆解时的 `svn info` 实测口径）。

### 9.3 背景：p12 转换原理（手工两步法已被平台自动转换取代）

openssl 3 默认 provider 读不出 RC2-40 老加密 p12，且 `openssl pkcs12 -legacy -export` 直接重打包 p12 输入会报 "Could not read private key"，须两步：先 `-legacy -nodes` 解出 PEM bundle，再按块拆出 key/证书（首证书=实体、其余=链）后 `-export` 重打包（openssl 3 默认输出即 AES-256/SHA-256）。平台已把该流程收口在 `packages/svn-client/src/p12.ts`（上传期自动转换，容器冒烟已在 SECLEVEL=0 conf 环境下实证），管理端只需重传原件；手工配方仅作原理背景留存，日常操作不再使用。fgv100 原件含 2 证书（实体+链），该拆分算法已在 dev 手工两步法验证。

## 10. 安全纪律（部署全程有效）

- `.env` 与 `.secrets/` 永不入库、永不入包、永不贴进聊天或工单；`.env` 一律 `chmod 600`。
- `KB_MASTER_KEY` 与数据库备份分开保存：备份里没有主密钥，丢了主密钥 = 所有 SVN 凭据不可解。
- 镜像里**不含**任何 `.env`/`.secrets`（`.dockerignore` 已挡；save 的是镜像不是上下文，但纪律不变）。
- products/ 数据区只读原则不变：容器内只做 `svn update` / `svn cleanup`，不手工改其中代码。
- 审计与日志均不含口令材料；管理端密码只在 seed 时经 `.env` 提供，之后走管理端改密。
- 已泄漏进聊天记录的凭据（fgv100 客户端 p12 密码、SVN Basic 密码）交付后按流程换证；本文档与仓库任何文件、日志、工单中不得出现这两个值（以及 email auth code、admin 密码）的任何字符。

> **review-share-token（2026-12-04）升级要点**：本迭代带 **1 个迁移**
> `1760000000021-ReviewShareToken`（`reviews` 加 `share_token_hash`、`share_token_created_at`，
> additive nullable + 非空 hash 的部分唯一索引，存量行全 NULL）。顺序 = **load 新镜像 → 重跑 migrate → up**；
> **无新增环境变量**（继续使用 `KB_WEB_BASE_URL`、`KB_SVN_AUTHOR_EMAIL_DOMAIN`），compose 文件无变更。
> 结果邮件正文精简为六行，链接为 `<KB_WEB_BASE_URL>/reviews/<id>?token=kbr_…`；收件人无需登录即可
> 只读查看该评审，其它页面/接口仍不可用。漏跑 migrate 的直接症状 = 评审终态发信时报
> `column "share_token_hash" does not exist`。
>
> 同轮修正：api/worker 的 `dns` 上游移除了在服务器网络不可达的公网 DNS，只保留 `223.5.5.5`
> （此前 worker 默认解析会超时，显式指定 223.5.5.5 正常）。**compose 文件有变更**，需把
> dev 机 `ops/docker-compose.yml` 覆盖到服务器后再 `up -d` 重建 api/worker。

> **notification-resend-email（2026-12-04）升级要点**：本迭代带 **1 个迁移**
> `1760000000022-NotificationResendPayload`（`notifications` 加 `resend_payload JSONB`，
> additive nullable，存量行全 NULL）。顺序 = **load 新镜像 → 重跑 migrate → up**；
> **无新增环境变量**，compose 无变更。功能：admin 在通知中心对「评审报告邮件未发出」兜底
> 通知点「重发」，原样重发（同地址、同正文、同 token 链接）；旧通知无载荷时按正文解析，
> 解析不出的不显示按钮。漏跑 migrate 的直接症状 = `GET /notifications` 报
> `column "resend_payload" does not exist`；同时 `writeInboxToAdmins` 的 INSERT 也引用该列，
> admin 兜底站内信（含同步失败告警）会写入失败（表现为日志报错、兜底通知缺失）。
