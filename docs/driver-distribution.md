# 驱动分发

uNAS 使用两种驱动包。AutoOAI 使用站点适配包 `xhs-adapter` 和 `doubao-adapter`，随应用目录分发。小红书独立搜索驱动 `xhs-search` 由 `drivers/xhs/driver.json` 定义，提供只读搜索卡片和封面的选择器。

## 网站适配包

AutoOAI 在已授权的后台标签页直接打开小红书搜索地址。WebKernel 临时注册随扩展打包的脚本，在文档启动时观察网站自身的 Fetch 和 XHR 请求。仅接收指定接口、当前关键词和第一页的 JSON 响应，大小上限为 2 MiB。Fetch 按流检查字节数。XHR 由浏览器接收完整响应，观察脚本在访问正文前检查浏览器报告的接收字节数，并核对传回的 UTF-8 大小。脚本不读取 Cookie 或请求头，不重放请求。收到结果或超时后停止观察，标签页被接管时也会停止观察并清除暂存结果。

驱动按响应顺序选取五篇不同的图文笔记，按笔记编号关联页面上的完整封面链接，跳过视频、广告和重复图片。遇到登录验证、限流、页面变化或有效结果不足时暂停。展开核验任务可打开对应笔记或下载封面。下载使用已授权的 HTTPS 地址，拒绝重定向，单张上限为 8 MiB。

响应读取和下载需要同时更新 WebKernel 和 WebOS。旧版签名选择器包仍可用于核对页面卡片，单独更新选择器包不会安装响应读取功能。

更新对应目录中的 `site-adapter.json` 和应用清单版本，按[应用分发](app-distribution.md)构建 WPK。签名目录由 `apps-stable` 提供。平台代码、受信服务和能力声明见[驱动解析](architecture.md#驱动解析)。

## 跨页面传递图片

应用在每次执行时创建独立的 `ImageClipboard`（`@webos/driver-sdk/image-clipboard`），由工作流选择来源、图片顺序、目标和粘贴时机。来源驱动通过 `readImage` 返回内存图片。应用逐张调用 `copy`，在上传授权和检查点完成后，调用 `paste(数量, 接收函数)` 将整批图片交给目标驱动。交接时即清空该批图片，任务结束时应用调用 `clear()`。任务快照仅保留来源信息。

AutoOAI 选择豆包驱动的 `paste` 模式。内核复核站点授权、后台标签页所有权、文档和输入区状态，向目标编辑器派发一次带图片的粘贴事件。目标驱动确认五张附件全部上传后才允许发送。若网站未接收粘贴、附件不全或状态不明确，暂停核对，禁止自动重试。新增目标驱动在清单中声明 `images.paste.v1` 并提供 `pasteImages` 接口。内核只允许向已启用、获得站点授权且声明该能力的驱动页面粘贴。粘贴事件只代表已派发，应用仍须调用对应驱动的接收确认逻辑。

自动传递使用工作台内存，不读写操作系统剪贴板，也不将图片下载到本地文件。用户主动选择“下载封面”仍可保存文件。

## 独立搜索驱动

1. 在 uNAS 的 `driver-release` Environment 配置签名私钥 `CORE_DRIVER_SIGNING_PRIVATE_KEY_B64`，格式为 RSA PEM 的 Base64。对应的 RSA SPKI DER 公钥配置为 `CORE_DRIVER_PUBLIC_KEY_B64`。
2. 更新 `drivers/xhs/driver.json` 的配置和版本。从 `main` 运行 **Sign driver distribution**，目录序号须大于当前 `drivers-stable` 的序号。
3. 工作流读取现有签名目录并继承撤销摘要，将 `driver.json` 发布到 `driver-xhs-search-v<版本>`，逐字节复核后更新 `drivers-stable` 的 `drivers.json`。Pages 工作流分发通过检查的目录和资产。

独立驱动目录最长有效 30 天。要撤销驱动，在签发输入 `revoked_digests` 补充驱动资产的 SHA-256，并提高目录序号。WebKernel 会验证目录与资产的签名和摘要，验证失败时暂停搜索。
