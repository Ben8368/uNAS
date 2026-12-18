# 应用分发

`apps/sandbox-sample/` 是按需安装的安全中心应用，ID 为 `sandbox-sample`。它使用宿主 API 3，展示隔离执行与浏览器能力状态，并通过已授权的资源句柄读取合成测试记录。

工作流应用使用宿主 API 2，提供由宿主验证的流程定义。网站适配包使用宿主 API 5，只提供由宿主校验的 JSON 配置。工作流和驱动独立签名、更新。任务固定工作流与实际选用驱动的版本、清单摘要及签名包，恢复时继续使用原包。

网站结构不匹配或状态不明确时，工作流暂停任务并显示适配告警和驱动版本。用户可在应用中心检查更新。已进入上传或发送检查点的任务需要人工核对。

## 地点清单预检迁移

AutoOAI 的预检界面随 WebOS 镜像交付。先发布 `os-v0.0.2` 或包含该功能的后续稳定版，等 Pages 部署完成，在「AutoOAI → 物料准备」确认粘贴地点后出现本地预检结果，再发布移除 `place-list` 的应用目录。发布任务会从 Pages 回读签名通道和 PAT，核对镜像版本、摘要、撤销状态及 AutoOAI 工作流。检查失败时保留原稳定目录。

AutoOAI 在 PAT 模块中用 `replaces: ["place-list"]` 声明已承接预检功能。此字段仅供发布检查使用，不迁移权限、安装状态或用户数据。

只支持 JavaScript 的旧独立工作台无法打开 AutoOAI，目录更新后也无法再启动旧预检入口。请先按[安装和升级](webkernel.md#安装和升级)切换到正式 WebKernel 和新版 WebOS，安装并启用 AutoOAI。单独更新 WPK 无法升级预检界面。预检不需要网站驱动，点击「加入队列」才会创建任务。

## 签名目录和包

WebOS 桌面使用 `full` 宿主类型。目录条目的 `wpkSha256` 可以绑定同一标签下的 `<id>.wpk`。WPK 为 schema 1 的 JSON，包含 `manifestText` 和 `source`。宿主先验证整个包的摘要，再复核清单签名、入口字节、当前授权与依赖。若目录未声明 `wpkSha256`，宿主分别下载清单与入口。声明了 WPK 的条目校验失败时直接拒绝。

新目录条目的 `requirements` 包含 `minimumHostVersion`、`runtime`、`hostApiVersion`、`capabilities` 和宿主列表 `hosts`。前四个字段必须与签名包清单一致。`workspace.apps` 只收录独立宿主支持的 JavaScript 应用。`workspace.workflows` 单列工作流与站点适配包，仅工作流构建加载。桌面应用及需要下载、空闲状态、显示器或浏览器事件能力的应用仍需完整版。安装和启动均检查签名、摘要、授权与本地绑定。

`input.text` 在 uNAS 从宿主 `0.0.1` 起可用。发行时先验证对应宿主，再发布应用包，最后签发递增序号的目录。

- 目录入口为 uNAS Pages 的 `registry/catalog.json`，由 `apps-stable` 提供。目录正文包含 `type: app-catalog`、`schemaVersion: 1`、递增的 `sequence`、`issuedAt`、`expiresAt`、`apps` 和 `revokedManifestDigests`。新签发的目录还包含 `previousCatalogSha256`，记录上一版目录文件原始字节的 SHA-256，首次发布时为 `null`。目录条目包含应用 ID、版本、展示名称、描述、包清单 SHA-256。目录最长有效 30 天。
- 应用发布坐标为 `app-<id>-v<version>`。每个包包含 `app-manifest.json` 和一个入口文件。包清单正文绑定 `type: app-package`、应用 ID、版本、`runtime`、宿主 API 和最低版本、所需宿主能力，以及入口文件名、字节数和 SHA-256。
- 两种正文都放进包含 `keyId`、`body`、`signature` 的 JSON 外层。`body` 是原始正文的 Base64，`signature` 是对原始正文做 RSA-SHA256 后的 Base64。包清单 SHA-256 覆盖整个清单文件。WebKernel 先核对签名和摘要，再读取字段或运行脚本。`core-app-v1` 标识应用签名协议，按正文类型区分目录和包清单。
- WebKernel 记住本机已接受的最大目录序号和正文摘要，拒绝回放或同序号不同正文。已安装版本启动前重新获取签名目录，并复核本地入口文件和清单。撤销的版本可以停用或卸载。同一版本的文件发布后保持固定。

| `runtime` | `hostApiVersion` | 入口 | 宿主支持 |
| --- | --- | --- | --- |
| `javascript` | 1 | `app.js` | 旧版沙箱应用，支持经应用授权的 `sample.read` |
| `workflow` | 2 | 清单指定的 JSON 文件 | 由注册的本地验证器检查工作流定义 |
| `javascript` | 3 | `app.js` | 安全中心在沙箱中运行，支持 `host.capabilities` 和 `sample.records` |
| `desktop` | 4 | `desktop.json` | 文件管理、下载，uNAS 最低宿主版本为 `0.0.1` |
| `site-adapter` | 5 | `site-adapter.json` | 网站选择器适配配置，宿主逐字段验证，不能执行代码 |

WebKernel 按签名清单的 `runtime` 选择处理器，再复核 API 版本、入口和能力。清单未指定 `runtime` 时，按宿主 API 识别。应用内容或 SDK 变化时提高应用版本，保留已发布包的原字节与摘要。

| 交付边界 | 固定项 | 升级与恢复条件 |
| --- | --- | --- |
| 应用目录和包 | 目录和包 schema 1、宿主 API 1–5 | 每个包声明自己的 `minimumHostVersion`，宿主同时检查 API、入口和能力 |
| 网站适配 | 应用目录内的 API 5 签名包 | 两个适配应用须安装并启用，任务记录已用适配包的版本和摘要 |
| Core | 配置 schema 2、运行清单 schema 1、Wasm ABI 1 | 运行前复核最低 Core 版本、签名、摘要和 ABI；恢复继续使用任务固定的 Core |
| 任务检查点 | 应用 ID、版本、清单摘要与原始签名包 | 保留未完成任务的原包，恢复时复查授权与撤销记录 |

schema 1 每个包由一个独立入口和清单组成。工作流的必需驱动由签名包声明，宿主在启动时检查。可选能力由系统镜像声明，应用按用户选择验证驱动和网站权限，缺少可选驱动不影响打开工作流。旧签名包仍按原依赖检查。

## JavaScript 应用 SDK

在 `apps/<id>/` 添加 `app.manifest.json` 和 `app.js`。清单声明 `runtime: javascript`、`hostApiVersion: 3` 和所需的 `capabilities`。新应用可设置 `sdk: 3` 和 uNAS 最低宿主版本 `0.0.1`，使用 `sdk/syscall.js`。`sdk: 2` 绑定 `sdk/app.js`，未指定 SDK 时绑定 `sdk/sandbox.js`。切换 SDK 需要增加包版本。见[系统协议](architecture.md)。

### 系统调用 v1

SDK 3 通过 `runApp(async ({ syscall }) => …)` 提供调用入口。例如 `const { text } = await syscall('input.text')`。输入默认是空对象。沙箱与宿主分别检查请求编号、版本、输入字段和长度。每次运行最多 8 个请求、5 秒。宿主按签名清单、当前实例和浏览器授权逐次检查，拒绝时 SDK 抛出错误。

| 方法 | 能力 | 输入字段 | 结果字段 |
| --- | --- | --- | --- |
| `input.text` | 同方法名 | 无 | `text` |
| `storage.read`、`storage.write` | `storage.app` | 读无参数，写用 `text` | `preference` 或 `ok` |
| `crypto.sha256` | 同方法名 | `text` | `digest` |
| `system.cpu`、`system.memory`、`system.displays`、`downloads.active` | 各自同方法名 | 无 | `count`，内存以 MiB 计 |
| `system.platform`、`system.idle`、`host.capabilities` | 各自同方法名 | 无 | 分别为 `platform`、`idle`、`features` |
| `sample.open`、`sample.get`、`sample.close` | `sample.records` | 打开无参数，读取与关闭用 `handle` | 分别为 `handle`、`records`、`ok` |

除文件写入外，请求中的 `text` 和 `handle` 最长 64 个 UTF-16 代码单元。每个实例最多同时打开两个样例句柄。关闭、正常退出、异常、停用和超时都会使对应句柄失效。旧 Host API 1 的 `sample.read` 仍保留。运行时不将工作台 IPC 暴露给应用。

### 文件、事件与界面

- 获准使用 `vfs.app` 后，调用 `syscall('vfs.open', { text: 'tmp/0' })` 打开槽位，返回 `handle`。槽位名称为 `tmp/0`、`db/0` 或 `opfs/0`，编号范围为 0 至 15。前者仅存于当前实例，后两者按应用 ID 在 IndexedDB 与 OPFS 保存。卸载应用保留持久文件，当前的本地 JSON 导出不包含文件内容。
- 使用 `syscall('vfs.write', { handle, text })` 写入最多 8192 个 UTF-16 代码单元。`vfs.read` 和 `vfs.close` 只接收句柄。每个实例最多打开四个文件，不能传入系统路径或自行访问用户文件。
- 独立工作台的「应用文件」由用户选择本机或下载目录中的 UTF-8 文本，确认后覆盖指定持久槽位。下载与删除在宿主执行。应用无法自行打开下载目录。单文件限制为 8192 个 UTF-16 代码单元。
- 完整版的 `events.navigation` 和 `events.network` 使用 `.open`、`.read`、`.close`。运行时用户选择当前窗口的 HTTPS 文档，须已授权对应来源和 `webNavigation`，网络计数还需 `webRequest`。仅统计所选主文档的同页导航与同源请求完成次数，切换文档、关闭标签、撤权或退出时清除订阅。沙箱拿不到页面内容和请求地址。
- 完整版提供 `events.tabs` 和 `events.downloads`。调用对应的 `.open`、`.read`、`.close` 订阅、读取并清空计数、释放监听。每个实例最多两个订阅，每种事件最多累计 255 次。仅返回标签切换、标签关闭和本扩展新建下载的计数。浏览器权限仍需单独授予。
- 声明 `input.text` 的 SDK 3 应用可在清单设置 `view`。第一版仅允许 `version: 1`、非空的 `placeholder` 和 2 至 10 的整数 `rows`。界面描述随目录签名。宿主保留输入的无障碍名称、授权流程与执行按钮。更新目录时需递增序号。
- 带 `view` 的应用可在清单顶层声明 `"controls": ["trim", "unique"]`。独立工作台显示去掉行首尾空白和分组内去重两个可选框。它们默认关闭，不会覆盖原输入。旧宿主忽略该字段。
- 在支持历史导出的应用中选择「导出只读历史」，再在独立工作台「历史记录」预览并确认导入。只接收已完成的展示结果，按应用、版本、记录编号去重。单文件上限 1 MiB、256 条。冲突跳过，撤销只删除上次新增记录。导入不会恢复授权、接管旧任务或发送数据。

- 兼容入口 `runAutoOaiApp(async host => ({ title, rows }))` 接收返回标题和字符串数组的回调，由工作台呈现。
- `host.features()` 需要 `host.capabilities`，返回标签页、注入、主机权限检查、CPU 和内存接口的可用性布尔值。
- `host.withSampleRecords(read)` 需要 `sample.records`。SDK 打开句柄、读取合成记录并释放句柄。句柄只在创建它的应用运行中有效，停用或终止运行时由宿主回收。
- 每次运行有 5 秒和 8 次请求的上限。工作台的授权提示来自签名清单，宿主逐次检查当前授权。能力探测的布尔值不代表应用获得直接调用对应 Chrome API 的权限。

## 正式发布

1. 生成应用专用 RSA 密钥对，使用 uNAS 的 `app-release` Environment 保存 PEM 私钥的 Base64，Secret 名为 `CORE_APP_SIGNING_PRIVATE_KEY_B64`。把 SPKI DER 公钥的 Base64 配置为 uNAS 的 Actions Variable `CORE_APP_PUBLIC_KEY_B64`。Wasm 和扩展凭证使用各自的签名密钥。
2. 应用或驱动更新合入 uNAS `main` 后，运行 **Sign app distribution** 工作流，填写比已发布目录大的序号。工作流验签当前目录、保留撤销记录，并逐字节比较对应 Release 已有资产。需要紧急撤销时，在 `revoked_digests` 追加包清单摘要。
3. 工作流发布清单、入口和 WPK，逐字节下载复核后更新 `apps-stable`，并保存 `signed-app-distribution` 供审计。
4. Pages 工作流验证稳定目录和各包的清单、入口及摘要，再公开部署。首次签发的基线摘要为 `null`。后续从 `apps-stable` 读取当前签名目录，递增 `sequence` 并保留撤销记录。应用中心读取失败时，用户仍可停用或卸载本机应用。

**Verify published releases** 复核内核 ZIP 和系统稳定通道，从已签名的 PAT 读取模块依赖并检查正式目录。应用目录或扩展租约距离到期不足 7 天时，工作流会发出告警。

应用部署只涉及 GitHub Release 资产和目录文件。样例在不具备工作台权限的 Sandbox 页面中启动独立 Worker，应用界面由工作台渲染。宿主通过独立消息通道绑定应用 ID 和包摘要，校验每次测试数据请求及输出，停用、超时或关闭工作台时终止 Worker。

安装状态、入口文件和应用授权通过 `chrome.storage.local` 的同一条记录提交更新，扩展使用 Web Locks 处理多窗口写入。地点任务开始时，在 IndexedDB 中一并保存检查点、应用版本、清单摘要和已验签的原包。新任务读取当前已启用的安装版本。暂停或中断在可能已经发送的阶段时，恢复按原包再验签，只读取原会话回复。停用、卸载、撤销原包或丢失原包时，恢复会停在检查点。

更新失败时，本机保留此前提交的旧版本和授权。目录撤销记录持续累积，宿主拒绝后续遗漏已生效撤销记录的目录。已成功发布的版本需要回退时，发布新的目录序号并引用没有被撤销的原签名包，保留该包的原字节和摘要。发布工作流摘要包含提交、目录序号、目录摘要、签名公钥指纹和包清单摘要。

## 计划轮换应用签名密钥

1. 在 WebKernel 保留原 `CORE_APP_PUBLIC_KEY_B64`，将新公钥配置为 `CORE_APP_ROTATION_PUBLIC_KEY_B64`，先发布并部署可验证两把公钥的过渡扩展。仍只信任旧公钥的扩展需要更新才能读取切换后的目录。
2. 在 uNAS 将原 SPKI DER 公钥的 Base64 配置为仓库级 Variable `CORE_APP_PREVIOUS_PUBLIC_KEY_B64`，并将仓库级 `CORE_APP_PUBLIC_KEY_B64` 更新为新公钥。在 `app-release` Environment 将 `CORE_APP_SIGNING_PRIVATE_KEY_B64` 更新为新私钥。为将要签发的应用使用新的发布版本。工作流使用旧公钥验证当前目录，继承其撤销记录，以更大的序号用新私钥签发目录及包。合并检查允许旧公钥验证当前目录，要求待发布目录通过新公钥验证。签名改变会改变清单字节和摘要，旧发布资产须保留原字节。
3. 按正式发布步骤先上传并复核新包，再提交新目录。过渡扩展可以读取新目录并继续验签已安装的旧包与恢复任务固定的旧包。原有摘要、撤销和授权检查继续生效。
4. 新目录发布后可移除 `CORE_APP_PREVIOUS_PUBLIC_KEY_B64`。已安装的应用升级且依赖上一把公钥的任务结束后，移除 `CORE_APP_ROTATION_PUBLIC_KEY_B64` 并发布只信任新公钥的扩展。
