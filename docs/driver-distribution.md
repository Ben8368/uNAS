# 驱动分发

uNAS 使用两种驱动包。AutoOAI 使用站点适配包 `xhs-adapter` 和 `doubao-adapter`，随应用目录分发。小红书独立搜索驱动 `xhs-search` 由 `drivers/xhs/driver.json` 定义，提供只读搜索卡片和封面的选择器。

## 网站适配包

更新对应目录中的 `site-adapter.json` 和应用清单版本，按[应用分发](app-distribution.md)构建 WPK。签名目录由 `apps-stable` 提供。平台代码、受信服务和能力声明见[驱动解析](architecture.md#驱动解析)。

## 独立搜索驱动

1. 在 uNAS 的 `driver-release` Environment 配置签名私钥 `CORE_DRIVER_SIGNING_PRIVATE_KEY_B64`，格式为 RSA PEM 的 Base64。对应的 RSA SPKI DER 公钥配置为 `CORE_DRIVER_PUBLIC_KEY_B64`。
2. 更新 `drivers/xhs/driver.json` 的配置和版本。从 `main` 运行 **Sign driver distribution**，目录序号须大于当前 `drivers-stable` 的序号。
3. 工作流读取现有签名目录并继承撤销摘要，将 `driver.json` 发布到 `driver-xhs-search-v<版本>`，逐字节复核后更新 `drivers-stable` 的 `drivers.json`。Pages 工作流分发通过检查的目录和资产。

独立驱动目录最长有效 30 天。要撤销驱动，在签发输入 `revoked_digests` 补充驱动资产的 SHA-256，并提高目录序号。WebKernel 会验证目录与资产的签名和摘要，验证失败时暂停搜索。
