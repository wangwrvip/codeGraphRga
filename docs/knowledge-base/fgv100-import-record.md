# FGV100 导入记录

- SVN URL：https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple（匿名只读，自签证书，统一 --trust-server-cert-failures unknown-ca）
- 导入方式：svn checkout 全量（设计文档方案 A），保留 .svn 工作副本

## 根索引职责边界（tasks.md 1.2）

- 仓库根新建 `codegraph.json`：`{"exclude": ["products/"]}`。
- 根索引只覆盖知识库元结构与文档（openspec/、docs/、.comet/ 等）；产品代码一律在项目目录内建独立索引。
- 根级排除一律走根 `codegraph.json`（本仓库非 git、无 .gitignore）；后续若出现 `mirror/` 等其他数据区，同步追加 exclude。

## SVN 探测（tasks.md 2.1）

- `svn info` 成功（2026-09-17）：Revision: 4160，Last Changed Rev: 4156（2026-08-31，作者 wangwenrong260601），Repository UUID 738d1c31-e39f-4626-b33c-519b4a3571ab。匿名只读可用。
- `svn list --depth immediates` 顶层条目（44 项）：NVR_UI/、app_config、build_app、diskop/、ff_mpi/、ff_script/、goahead-4.1.3/、goaheadcgi/、gpioctl/、gstreamer/、handle_alarm/、hi_dvr_bs_svn/、ipcpnp/、libStore/、libflv/、libipc/、liveStream/、log/、moduleDialte/、mqtt_cli_app/、mqtts_onejson_soc_v2.1.0.2/、nginx/、npu_api/、nvr_qt_ui/、nvram/、onvif-t110/、product_test/、protocol/、protocol_version_config、rc/、ser_app/、shell/、sip_new/、sip_shareMeory/、systemlog/、udev-100/、udhcp/、websockets/、wpa_supplicant/、wpa_supplicant_8_M_6.x_rtw_r17190.20160415/、wpa_supplicant_hostapd-0.8_rtw_r24647.20171025/
- 初判：核心 NVR 业务目录（NVR_UI、liveStream、handle_alarm、protocol、ser_app、ipcpnp、ff_mpi、hi_dvr_bs_svn、nvr_qt_ui 等）+ 厂商/第三方大树候选（两棵 RealTek wpa_supplicant、goahead-4.1.3、nginx、onvif-t110、udev-100、mqtts_onejson_soc、gstreamer、wpa_supplicant）——体积实测后定 exclude（Task 6）。

## 实测记录（tasks.md 2.3）

- **总体积**：2.5G（<20G，维持方案 A 全量导入，不降级 sparse）。
- **文件数**（排除 .svn）：13,409。
- **扩展名 Top**：h=4076、c=2129、cpp=1075、png=1064、tcc=667、html=589、js=346、gif=224、hpp=137、ui=101——C/C++ 源约 7,280 个（含 tcc），是索引主体。
- **顶层目录体积排名**：npu_api 847M、NVR_UI 126M、gstreamer 71M、ff_mpi 50M、nginx 49M、onvif-t-110 46M、goahead-4.1.3 43M、hi_dvr_bs_svn 23M、wpa_supplicant_8_M 13M、wpa_supplicant_hostapd 9.7M、mqtts_onejson_soc 9M、goaheadcgi 6.8M、protocol 6.7M、sip_shareMeory 6.4M、diskop 6.2M。
- **目录定性抽检**：
  - `npu_api/`：NPU 厂商 SDK——1,439 h + 869 cpp 为 SDK 样例/文档，847M 主体是模型权重（yolov8s 系列 .hef、ppocr.rknn，>1MB 自动跳过）与 libnpu_api.so → **exclude**
  - `onvif-t-110/`：gSOAP 生成代码（dom.c/duration.c/httpda.c/mecevp.c 等）→ **exclude**
  - `gstreamer/`：**业务代码**——gstdetectionboxmeta/gstdetectorsink/gstdetectorsrc/gstvideodetector 为智能检测自定义插件 → 正常索引
  - `ff_mpi/`：hi_mpp/rk_mpp 业务封装（src/video/audio）→ 正常索引
  - `NVR_UI/`：Qt 业务 UI（479h/153c/146cpp + 资源）→ 正常索引

## SDK/排除策略决策（tasks.md 3.1 输入）

| 顶层目录 | 体积 | 定性 | 处置 |
|---|---|---|---|
| npu_api/ | 847M | NPU 厂商 SDK + 模型权重 | exclude |
| nginx/ | 49M | 上游 nginx 源码 | exclude |
| onvif-t-110/ | 46M | gSOAP 生成代码 | exclude |
| goahead-4.1.3/ | 43M | 嵌入式 webserver 上游 | exclude |
| wpa_supplicant/ | — | RealTek 上游 ×3 棵 | exclude |
| wpa_supplicant_8_M_6.x_rtw_r17190.20160415/ | 13M | 同上 | exclude |
| wpa_supplicant_hostapd-0.8_rtw_r24647.20171025/ | 9.7M | 同上 | exclude |
| udev-100/ | — | 上游 udev | exclude |
| udhcp/ | — | 上游 dhcp | exclude |
| mqtts_onejson_soc_v2.1.0.2/ | 9M | OneJSON MQTT SDK | exclude |
| product_test/ | — | 产测代码（通用名） | deprioritize |
| gstreamer/ ff_mpi/ NVR_UI/ liveStream/ handle_alarm/ protocol/ ser_app/ ipcpnp/ hi_dvr_bs_svn/ goaheadcgi/ sip_new/ sip_shareMeory/ diskop/ libStore/ libflv/ libipc/ nvr_qt_ui/ npu 相关业务调用等 | — | FGV100 业务代码 | 正常索引 |

（>1MB 二进制、.svn、常见构建目录由 codegraph 内建跳过，无需配置。）

## 项目索引（tasks.md 3.1）

- 命令：`codegraph init products/surveillance/fgv100`（CLI 一次性建立，未启动项目级 watch——无 daemon pid 残留，符合设计）。
- 耗时：13.4s（预算 30 分钟）；总 wall 40s。
- **V3 统计**：files=3,043、nodes=62,483、edges=137,597、DB=146.5MB（≤2G 预算）、state=complete、languages=[c, cpp, javascript, typescript, xml]。
- 项目级 `codegraph.json`：exclude 10 个厂商/生成目录（见上表），deprioritize product_test/。


