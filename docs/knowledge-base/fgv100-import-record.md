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

