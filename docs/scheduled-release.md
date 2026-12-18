# GitHub 定期发布

[`uNAS 定期发布`](../.github/workflows/scheduled-release.yml) 每天北京时间 03:17 从 `main` 创建一个日期 Release。Tag 使用 `YYYY-MM-DD`，Release 不区分稳定版和测试版。

## 发布周期

- 应用和驱动每天从当天 `main` 构建并上传。
- WebOS 在首次日期发布时构建，后续每 7 天构建一次，版本号来自 `system/package.json`。有合适的基线时同时发布增量补丁。
- WebKernel 每 28 天构建一次。若 `kernel/package.json` 指定了尚未登记的新版本，下一个日期 Release 提前发布 WebKernel 和 WebOS。周期发布时，已登记的内核版本会先递增补丁版本，再在构建后将版本和发布登记写入同一个 `main` 提交。首次发布时间和构建 ID 保持原值。
- 触发周期以 `scripts/release-plan.mjs` 的 `2026-12-18` 首次完整发行日期为锚点。WebKernel 每 28 天、WebOS 每 7 天发布，应用和驱动每天发布；周期日的所有产物进入同一个日期 Release。首个日期 Release 汇总 WebKernel、WebOS、应用和驱动。

检查 GitHub 上 `system-release` 和 `kernel-release` 的部署分支规则，若规则限制了部署分支且尚未允许 `main`，请添加 `main`。保留对应的签名密钥和审批策略。若分支规则限制向 `main` 写入，还需允许工作流提交内核版本和运行配置。

应用目录 `catalog.json`、驱动目录 `drivers.json` 每天放在当天 Release。首次从 `apps-stable` 和 `drivers-stable` 继承序号和撤销历史，后续沿已完成的日期 Release 推进。周期性资产上传并复核后，工作流发布 `release-ready.json`，Pages 据此选择可组装的日期 Release。

## 客户端更新

应用中心打开时读取 Pages 的 `registry/catalog.json`，比较已安装版本和目录版本，并展示可用更新。独立驱动在使用前读取 Pages 的 `registry/drivers.json`，校验最新目录与资产；更新配置在下次使用时生效。WebKernel 启动时从 Pages 的 `os-stable/channel.json` 读取最新系统通道，通道正文包含日期 Release Tag，因此 WebOS 可以下载同一 Release 中的最新 PAT。扩展更新配置使用 `releaseTags` 将源码版本映射到日期 Release。

## 故障恢复

同一天可重跑同一个工作流运行，复用日期 Release 的首次发布时间和标签指向的源码提交，逐字节复核已有资产并补传缺失资产。已写入完成标记时，重跑核对该标记并恢复 Pages 部署。变更源码或签发参数后的发布使用下一日期 Release。Pages 从最新完成的各类资产组装目录并保留旧客户端兼容路径。定期工作流等待对应的 Pages 部署完成，部署失败时会在工作流结果中显示。
