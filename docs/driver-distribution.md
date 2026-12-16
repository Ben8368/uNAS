# 驱动分发

uNAS 使用两种驱动包。AutoOAI 使用站点适配包 `xhs-adapter` 和 `doubao-adapter`，随应用目录分发。小红书独立搜索驱动 `xhs-search` 由 `drivers/xhs/driver.json` 定义，提供只读搜索卡片和封面的选择器。

## 网站适配包

AutoOAI 在已授权的后台标签页直接打开小红书搜索地址。WebKernel 临时注册随扩展打包的脚本，在文档启动时观察网站自身的 Fetch 和 XHR 请求。仅接收指定接口、当前关键词和第一页的 JSON 响应，大小上限为 2 MiB。脚本不读取 Cookie 或请求头，不重放请求，收到结果或超时后停止观察。

驱动按响应顺序选取五篇不同的图文笔记，按笔记编号关联页面上的完整封面链接，跳过视频、广告和重复图片。遇到登录验证、限流、页面变化或有效结果不足时暂停。展开核验任务可打开对应笔记或下载封面。下载使用已授权的 HTTPS 地址，拒绝重定向，单张上限为 8 MiB。

响应读取和下载需要同时更新 WebKernel 和 WebOS。旧版签名选择器包仍可用于核对页面卡片，单独更新选择器包不会安装响应读取功能。

更新对应目录中的 `site-adapter.json` 和应用清单版本，按[应用分发](app-distribution.md)构建 WPK。签名目录由 `apps-stable` 提供。平台代码、受信服务和能力声明见[驱动解析](architecture.md#驱动解析)。

## 独立搜索驱动

1. 在 uNAS 的 `driver-release` Environment 配置签名私钥 `CORE_DRIVER_SIGNING_PRIVATE_KEY_B64`，格式为 RSA PEM 的 Base64。对应的 RSA SPKI DER 公钥配置为 `CORE_DRIVER_PUBLIC_KEY_B64`。
2. 更新 `drivers/xhs/driver.json` 的配置和版本。从 `main` 运行 **Sign driver distribution**，目录序号须大于当前 `drivers-stable` 的序号。
3. 工作流读取现有签名目录并继承撤销摘要，将 `driver.json` 发布到 `driver-xhs-search-v<版本>`，逐字节复核后更新 `drivers-stable` 的 `drivers.json`。Pages 工作流分发通过检查的目录和资产。

独立驱动目录最长有效 30 天。要撤销驱动，在签发输入 `revoked_digests` 补充驱动资产的 SHA-256，并提高目录序号。WebKernel 会验证目录与资产的签名和摘要，验证失败时暂停搜索。
