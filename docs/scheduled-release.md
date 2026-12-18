# GitHub 定期发布

[`uNAS 定期发布`](../.github/workflows/scheduled-release.yml) 每天北京时间 03:17 从 `main` 创建一个日期 Release。Tag 使用 `YYYY-MM-DD`，Release 不区分稳定版和测试版。

## 发布周期

- 应用和驱动每天从当天 `main` 构建并上传。
- WebOS 每 7 天构建一次，版本号仍来自 `system/package.json`。
- WebKernel 每 28 天构建一次，版本号仍来自 `kernel/package.json`。
- 触发周期以 `scripts/release-plan.mjs` 的 `2026-12-16` 首次发行日期为锚点。周期日的所有产物进入同一个日期 Release。

应用目录 `catalog.json`、驱动目录 `drivers.json` 每天放在当天 Release；WebOS 周期日再追加 `channel.json` 和 PAT，28 天周期日再追加 WebKernel ZIP。Pages 组装公开下载目录时选择各类资产的最新日期 Release，并把目录中的 `releaseTag` 用作客户端实际下载坐标。

## 客户端更新

应用中心读取 Pages 的 `registry/catalog.json`，比较已安装版本和目录版本。独立驱动读取 `registry/drivers.json`，在驱动使用前校验最新目录。WebKernel 从 Pages 的 `os-stable/channel.json` 读取系统通道；通道正文包含日期 Release Tag，因此 WebOS 可以下载同一 Release 中的 PAT。扩展更新配置使用 `releaseTags` 将源码版本映射到日期 Release。

## 故障恢复

同一天重跑会复用已有日期 Release 并按资产名补传。应用、驱动、系统或内核任务失败时，Release 会保留已上传资产，后续重跑继续复核并补齐。发布完成后 Pages 工作流重新组装 `registry/` 和下载索引。
