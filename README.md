# uNAS

uNAS 是浏览器工作台，由 **WebKernel** 引导内核与 **WebOS** 用户态系统组成。内核、系统镜像、应用、驱动及 Wasm 从同一仓库独立构建和发布。uNAS 的各类发行产物均从 `0.0.1` 起编号，扩展版本等于内核版本。

```text
uNAS/
├── kernel/       WebKernel · 引导、HAL、IPC、运行时、加载、验签、存储和恢复
├── system/       WebOS · shell、app-center、services、settings、resources
├── drivers/      xhs、doubao
├── apps/         auto-oai、file-manager、downloads 及沙箱应用
├── core/         Rust Cargo 工程和 Wasm 源码
├── sdk/          系统调用及应用 ABI
├── packages/     共享 SDK、解析工具与界面组件
├── registry/     发行目录和 Core 运行配置
├── scripts/      独立构建、签名及发行工具
├── tests/        内核、用户态、契约和 Chromium 测试
└── .github/      CI、发行和 Pages 工作流
```

开发约定见根目录的 [AGENTS.md](AGENTS.md)，架构、安装和发布流程见[项目文档](docs/README.md)。

## 本地开发

```powershell
npm run deps
npm test
npm run typecheck
npm run build
```

`npm run build` 分别生成 `dist/WebKernel/` 与 `dist/preview/WebOS-v<版本>.pat`。`npm run build:kernel` 只编译 `kernel/`。`npm run build:apps` 和 `npm run build:drivers` 输出测试签名的独立套件。`npm run build:core` 使用 `core/rust-toolchain.toml` 构建 Wasm，`npm run build:core-preview` 另外生成测试签名的运行清单，`npm run build:all` 构建全部组件。

本地验收时，把同次预览构建的系统公钥交给内核，并在 Chrome 开发者模式加载扩展。打开 `workspace.html#recovery`，选择同次生成的 PAT。`dist/BootDemo.html` 可以直接打开查看引导界面。

```powershell
$env:SYSTEM_PUBLIC_KEY_B64 = Get-Content -Raw dist/preview/preview.spki
npm run build:kernel
```

先运行 `npm run build:core`，再用 `npm run test:contract` 验证同仓 SDK、ABI 和权限。`npm run test:browser` 使用 Playwright 验证扩展引导、应用中心、队列、离线启动、补丁和恢复，可用 `PLAYWRIGHT_MODULE` 与 `CHROMIUM_EXECUTABLE` 指定本地工具位置。

## 安装与更新

安装签名 ZIP 后首次打开 uNAS，WebKernel 从发行通道验证并安装 WebOS PAT。已安装的系统优先从本地启动。后续更新在后台检查，可用补丁优先重建签名镜像，补丁缺失或校验失败时下载完整 PAT。候选镜像进入备用槽。启动失败时回到仍受信任的旧槽。应用及网站驱动在应用中心按需安装。扩展本身通过 Chrome 开发者模式手动更新。

更新扩展时使用同一扩展公钥、安装目录和浏览器配置文件。系统镜像、应用包和任务队列分别存储。

## 发行

源码和正式签名资产由同一个 GitHub 仓库管理。公开下载使用 GitHub Pages。Pages 工作流从 GitHub Releases 读取白名单内的资产，校验摘要与发行索引后部署静态目录。将 Pages 发布源设为 GitHub Actions。私有仓库需要支持部署公开 Pages 的 GitHub 套餐。参阅 [GitHub Pages 自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。

| 发行入口 | 产物 | 版本来源 |
| --- | --- | --- |
| 稳定 Release `v<版本>` | 签名 `WebKernel-v<版本>.zip` | `kernel/package.json` |
| 稳定 Release `os-v<版本>` | 签名 `WebOS-v<版本>.pat`，有可用基线时生成 `.patch` | `system/package.json` |
| 稳定 Release `core-v<版本>` | `core.wasm` 和签名运行清单 | `core/Cargo.toml` |
| `Sign app distribution` | 应用及网站适配器 `.wpk` 和签名应用目录 | 各模块的 `app.manifest.json` |
| `Sign driver distribution` | 独立搜索驱动和签名目录 | `drivers/xhs/driver.json` |

正式构建入口集中在根目录。`package:kernel` 生成签名内核 ZIP，`package:pat` 生成签名系统镜像，`package:wpk` 构建应用与站点适配包。已有两份签名 PAT 时，可通过 `npm run package:patch -- <基准PAT> <目标PAT>` 生成补丁，使用 `SYSTEM_PUBLIC_KEY_B64` 复核两个镜像。

稳定应用和驱动目录由 `apps-stable` 与 `drivers-stable` 提供。WebKernel 正式发布后，将摘要中的 `releasedAt` 和构建 ID 登记到 `registry/runtime-config.json`。

### 首次发行

确认发布提交已进入 `main`，并通过内核、系统、契约及浏览器引导检查。准备正式产物对应的源码获取方式，并从持有的 WebKernel ZIP 签名密钥导出公钥 `build-public.pem`，通过用户可独立信任的渠道提供下载或校验指纹。各签名用途使用独立密钥。表中的 Secret 使用 PEM Base64，Actions Variable 使用 RSA SPKI DER Base64。

| 发行环境 | Environment Secret | 仓库级 Actions Variable |
| --- | --- | --- |
| `system-release` | `SYSTEM_SIGNING_PRIVATE_KEY_B64` | `SYSTEM_PUBLIC_KEY_B64` |
| `core-release` | `CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64` | `CORE_RUNTIME_PUBLIC_KEY_B64` |
| `app-release` | `CORE_APP_SIGNING_PRIVATE_KEY_B64` | `CORE_APP_PUBLIC_KEY_B64` |
| `driver-release` | `CORE_DRIVER_SIGNING_PRIVATE_KEY_B64` | `CORE_DRIVER_PUBLIC_KEY_B64` |
| `kernel-release` | `BUILD_SIGNING_PRIVATE_KEY_B64` | `CHROME_EXTENSION_PUBLIC_KEY_B64` 固定扩展 ID，使用独立于 ZIP 签名的密钥 |

以下步骤以 `0.0.1` 的首次发行为例。各组件的稳定标签应指向经过验证的 `main` 提交。

1. **WebOS。** 发布稳定 Release `os-v0.0.1`，等待系统工作流上传并回读 `WebOS-v0.0.1.pat`，确认 `os-stable` 已包含签名 `channel.json`。首版没有生成补丁所需的旧镜像。
2. **Core。** 发布稳定 Release `core-v0.0.1`，通过 `core-release` 环境审批，确认工作流回读复核了 `core.wasm`、`runtime-manifest.json` 和 `runtime-manifest.sig`。`latestCoreVersion` 已为 `0.0.1` 时无需改动。后续版本在 Core 发布复核通过后更新该字段。
3. **应用和独立驱动。** 在 `main` 运行 **Sign app distribution** 和 **Sign driver distribution**，首次分别使用 `sequence=1` 和 `revoked_digests=[]`。确认应用 Release 包含签名清单、入口和 WPK，`apps-stable` 包含 `catalog.json`。确认 `driver-xhs-search-v0.0.1` 包含 `driver.json`，`drivers-stable` 包含 `drivers.json`。
4. **WebKernel。** 等待前三项的签名复核通过后发布稳定 Release `v0.0.1`，确认上传并回读 `WebKernel-v0.0.1.zip` 和 `WebKernel-v0.0.1.zip.sig`。用工作流摘要中的首次 `releasedAt` 和 `buildId` 分别填写 `registry/runtime-config.json` 的 `releaseWindows["0.0.1"]` 和 `releaseBuildIds["0.0.1"]`，提交到 `main`。30 天的运行授权从 Release 首次发布时开始计时。
5. **上线验收。** 确认 **Deploy uNAS downloads** 和 **Verify published releases** 均通过。Pages 会在各发行结束后尝试组装，须等 WebOS 稳定通道、对应 PAT、配置指定的 Core 资产和有效应用目录齐备。检查 Pages 上的下载链接和 `registry/runtime-config.json`，用独立取得的 ZIP 验签公钥复核下载，从全新的浏览器配置按[安装步骤](docs/webkernel.md#安装和升级)验证首次启动。安装并启用小红书与豆包适配应用后，再验证 AutoOAI 所用的 Core 就绪检查。

签名环境、公钥及发布检查见 [WebKernel](docs/webkernel.md)、[WebOS](docs/webos.md)和[系统协议](docs/architecture.md)。预计公开下载地址为 `https://ben8368.github.io/uNAS/`。桌面在扩展沙箱运行，正式镜像交付编译后的客户端资源。客户端运行产物可以被分析。源码采用 [AGPL-3.0-only](LICENSE)，对外发行前需落实对应源码的提供方式。
