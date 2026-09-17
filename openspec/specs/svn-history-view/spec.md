# svn-history-view Specification

## Purpose
TBD - created by archiving change web-code-search-browse. Update Purpose after archive.
## Requirements
### Requirement: 提交记录浏览
系统 SHALL 提供项目提交记录列表：默认读取 commits 缓存表（由同步管道/监听写入），支持按作者、时间段、关键字过滤与分页；缓存未命中或滞后时 SHALL 回源 `svn log` 并补写缓存。

#### Scenario: 列表与过滤
- **WHEN** 用户打开项目提交历史并按作者过滤
- **THEN** 列表仅显示该作者的提交（revision、时间、说明、改动文件数）

### Requirement: 单提交详情与 diff
系统 SHALL 展示单次提交的说明、作者、时间、改动文件清单与逐文件 diff（side-by-side 渲染）；diff 数据按需从 `svn diff -c <rev>` 获取，SHALL 支持任意两 revision 的目录级对比。

#### Scenario: 查看单提交
- **WHEN** 用户点击某条提交记录
- **THEN** 展示该 revision 的完整 diff，新增/删除行高亮

#### Scenario: 两版本对比
- **WHEN** 用户选择 r100 与 r150 进行对比
- **THEN** 返回两 revision 间的累积变更文件与 diff

### Requirement: 历史查询降级
当 SVN 服务器不可达时，历史页面 SHALL 仍可展示 commits 缓存表中的已有记录并明确标注数据截止时间；diff 类按需查询失败时 SHALL 返回友好错误与重试入口。

#### Scenario: 服务器不可达
- **WHEN** SVN 服务器连接失败时浏览提交历史
- **THEN** 页面展示缓存数据与"数据截止于 T 时刻"提示，不白屏

