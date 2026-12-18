# uNAS 系统镜像与运行协议

## 独立发行

uNAS 在同仓维护 Chrome 引导内核 WebKernel 和独立安装的用户态系统 WebOS。两者从 `0.0.1` 开始独立编号，版本分别取自 `kernel/package.json` 和 `system/package.json`。开发版使用 `npm ci`、`npm run build` 生成 `dist/preview/WebOS-v<版本>.pat` 和临时公钥 `preview.spki`。正式构建在受保护的 GitHub Actions 环境进行，签名资产从 GitHub Pages 下载。

| 产物 | GitHub Release 标签 | Pages 下载坐标 |
| --- | --- | --- |
| 内核 ZIP 和签名 | `YYYY-MM-DD` | `YYYY-MM-DD/WebKernel-v<version>.zip` 及其签名 |
| 系统 PAT | `YYYY-MM-DD` | `YYYY-MM-DD/WebOS-v<version>.pat`，兼容 `os-v<version>/WebOS-v<version>.pat` |
| 系统索引 | `YYYY-MM-DD` | `os-stable/channel.json` |
| 独立 WPK | `YYYY-MM-DD` | `YYYY-MM-DD/<id>.wpk`，兼容 `app-<id>-v<version>/<id>.wpk` |
| 系统补丁 | `YYYY-MM-DD` | `YYYY-MM-DD/from-<旧摘要>.patch`，兼容 `os-v<version>/from-<旧摘要>.patch` |
| Core | `core-v<Cargo 版本>` | `v<Cargo 版本>/` 下的 Wasm、运行清单和签名 |

## 安装和回退

PAT 是最多 16 MiB 的 UTF-8 JSON，只有 `channel` 和 `payload` 两个字符串。前者采用 `system-v1` 信封，RSA-SHA256 签名覆盖 Base64 解码后的正文原始字节。正文为 `system-image`，包含 schema 1、Kernel API 1、系统版本、序号、签发时间、到期时间、载荷 SHA-256 和累计撤销摘要。后者是包含 `modules`、`desktop`、`services`、`theme` 的 JSON，摘要覆盖该字符串的 UTF-8 字节。此格式仅用于 WebOS。

首次点击扩展图标会获取固定通道，先记住签名序号和撤销记录，再下载对应 PAT。镜像与通道必须一致。安装器通过 Web Locks 串行操作 IndexedDB 的 `webkernel-boot-v1`，在同一个事务中写入备用槽和待启动指针。启动时复验签名、有效期、API、模块依赖及摘要。新桌面挂载后切换活动槽并检查后台服务。启动失败尝试仍有效且未撤销的旧槽，自动回退不会降低已接受的序号。

后续打开先使用本地镜像，后台检查更新。已有兼容镜像时尝试从当前摘要下载补丁。补丁是 schema 1 的 JSON，包含 `baseSha256` 与 `changes`。允许替换 `modules`、`desktop`、`services`、`theme` 这四个载荷段。重建后的 PAT 通过目标通道的签名及摘要验证，才会进入备用槽。补丁不可用时下载完整 PAT。离线时执行本机已知的撤销策略。用户数据、已安装包和任务队列独立保存。更新扩展时保持同一扩展 ID。

## 发布步骤

1. uNAS 设置 `SYSTEM_PUBLIC_KEY_B64`，格式为 RSA SPKI DER Base64，至少 2048 位。`system-release` 环境单独保管 `SYSTEM_SIGNING_PRIVATE_KEY_B64`，格式为 PEM Base64。与 Core、应用、驱动、扩展身份和 ZIP 签名密钥分离。预览私钥仅存在于构建进程内。
2. 在 `system/package.json` 设置 WebOS 版本。每 7 天的日期 Release 从 `main` 上的提交构建签名 PAT 和通道。Core 租期和应用目录过期时间独立。
3. `uNAS 定期发布` 验证、打包并上传 PAT、补丁和 `channel.json` 到同一个日期 Release。Pages 将最近的通道映射到兼容路径 `os-stable/channel.json`，客户端再按通道中的日期标签下载 PAT。需要撤销时将旧载荷摘要加入 `SYSTEM_REVOKED_SHA256` 的 JSON 数组，保留已登记的撤销摘要并发布修复版本。
4. 参照 [uNAS 发行说明](../README.md#发行)完成首次上线和 Core 授权登记。Pages 工作流从日期标签和白名单资产组装下载目录，内核构建不组装系统镜像。

## 隔离与接口

构建时 WebOS 自行发现清单并编译两个入口。只嵌入编译后样式、脚本和引用到的图标、壁纸。未发布原始 TS、TSX、Source Map 或测试。压缩与签名不能阻止客户端逆向，公开仓库中的源码仍可读取。

系统桌面和离屏后台各自运行在无同源权限的沙箱。系统 SDK 通过独立 MessagePort 发起调用，内核仅接受列出的操作。业务页面选择器和网站判断位于系统驱动中，HAL 限定授权来源、主文档及读写动作。应用中心安装的 JavaScript 另在受限 Worker 中运行。WPK 配置更新和 Worker 更新可独立发布，涉及 React 组件、后台实现或驱动逻辑时发布新 PAT。增加内核能力仍需更新扩展。

配对测试将生成的模块入口写到 `.product/generated`，直接引用仓库内的用户态源码来验证接口。GitHub 的 uNAS Runtime Contract 工作流用同一个提交运行 SDK、Wasm 契约和 Chromium 引导验收。

## 新增应用

在 `apps/` 下添加应用目录和 `app.manifest.json`。目录名与安装 ID 不同时，用 `sourceDirectory` 声明实际目录名。桌面应用可参考 `apps/downloads`，设置 `ui`、`window`、`category`，并让 `desktop.json` 的 `app` 等于新 ID。签名包安装且启用后才显示入口。工作流还需 `validator`、`entry`、`background` 和权限说明。后台入口导出 `createBackground(context)`，返回命令集合 `commands`、处理函数 `command` 和恢复函数 `kick`。组装器为每个应用分别调用工厂，以清单 ID 绑定 IPC 服务、恢复闹钟和队列。应用通过 `context.schedule` 调度，通过 `context.openStore` 访问自己的队列。

### 驱动解析

驱动放在 `drivers/<平台>`。平台的域名、选择器、权限来源、地址生成和页面交互由驱动维护。清单的 `service` 指向随系统镜像编译的受信模块，模块导出以能力名为键的 `services`。每个 `provides` 能力都要有对应实现。签名包仍然只提供 `site-adapter.json`，由 `validator` 指向的模块校验来源、站点和操作字段。

工作流用 `requires` 和 `dependencies` 声明必需能力和驱动 ID。每项必需能力在依赖范围内须有唯一的提供方，通过 `driverFor` 解析。

可选能力列在 `optionalRequires` 中，可以没有提供方，也可以有多个。使用 `optionalDrivers(appId, capability)` 列出候选，结合应用目录展示启用状态。用户选定后按 ID 解析并校验签名包。

```ts
import { selectedDriver } from '@webos/driver-sdk/resolve';
import { authorizeDriver } from '@webos/driver-sdk/authorize';

const search = selectedDriver(appId, 'images.search.v1', selectedId);
const { adapter, artifact } = await authorizeDriver(search);
```

能力声明和本地实现随签名系统镜像交付。更改必需依赖 ID 还需更新签名工作流。可选驱动在执行时校验启用状态、授权和网站权限，任务恢复时沿用已固定的签名身份。发行入口见[驱动分发](driver-distribution.md)。

### 沙箱应用

沙箱应用参考如下清单：

```json
{
  "schemaVersion": 1, "id": "digest-demo", "title": "摘要", "description": "计算文字摘要",
  "version": "0.0.1", "minimumHostVersion": "0.0.1", "kernelApi": 1, "osApi": 1,
  "runtime": "javascript", "hostApiVersion": 3, "sdk": 2, "capabilities": ["crypto.sha256"]
}
```

对应 `app.js`：

```js
runApp(async ({ invoke }) => ({ title: '摘要', rows: [await invoke('crypto.sha256', 'WebOS')] }));
```

每次运行独占 iframe、Worker、消息通道和资源句柄。应用中心允许不同应用并行运行，同一应用在一次运行结束前不能重复启动。停止、撤销、停用、升级或卸载只中止对应实例，关闭应用中心会清理所有在该窗口启动的沙箱。

每次运行最多 8 次请求、每个字符串参数最多 64 个字符、最多运行 5 秒。宿主重新核对当前安装摘要、启用状态、撤销、目录期限和授权。下表中除存储外，调用方法名与声明的能力相同。新增能力需使用包含对应 HAL 的宿主，发布新沙箱包时将 `minimumHostVersion` 设为首个支持该能力的正式扩展版本或更高。

| 能力 | 返回范围 |
| --- | --- |
| `input.text` | uNAS 从宿主 `0.0.1` 起，读取用户本次提交的文本，最多 32,768 个 UTF-16 代码单元。独立宿主分组运行时每次只提供一组 |
| `storage.app` | `storage.read` 和 `storage.write` 只操作当前应用的一项短偏好值 |
| `system.memory` | 可用内存，单位 MiB |
| `system.idle` | 浏览器空闲状态，需额外授予 `idle` |
| `system.platform` | 操作系统和架构 `{ os, arch }` |
| `system.cpu` | 逻辑处理器数量 |
| `system.displays` | 显示器数量，需额外授予 `system.display` |
| `downloads.active` | 由 WebOS 发起且尚未完成的下载数量，不返回文件名或地址 |
| `crypto.sha256` | 短文本的 SHA-256 十六进制摘要 |

## 生命周期

工作台通过 `kernel.hello` 获得绑定顶层文档的会话。请求包含协议版本、请求 ID、方法、参数、启动 ID 和会话 ID。只有内核明确拒绝旧会话时才重新握手重试；响应丢失时不得重发写请求。事件端口断开后退避重连并拉取完整状态。并发重复请求在内存拒绝；跨重启的副作用由应用持久化检查点保护。

服务工作线程允许休眠。启动、安装、冷启动及活动任务闹钟触发恢复。节能策略采用 2 分钟闹钟，平衡和性能采用 30 秒。性能策略在活动任务的租约内临时保活，每次租期最长 4 分钟。任务上报进展时可续期，同一租约自取得起累计最多 30 分钟。无任务不持续轮询网页。离屏文档按需复制诊断后关闭。全站权限默认关闭，各应用按自身声明独立授权。
