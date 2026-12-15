# WebOS

WebOS 是 [uNAS](../README.md) 的用户态系统，维护桌面、应用中心、应用、网站驱动和 AutoOAI Wasm Core。同仓 WebKernel 提供 Chrome MV3 引导、授权与调度，两者通过 Kernel API 1 协作。

uNAS 的 Pages 分发 WebKernel ZIP、签名 PAT、Core、应用和驱动。点击扩展图标自动安装系统，失败时可在恢复页选择本地 PAT。

开发约定见 [根目录的 WebOS 开发约定](../AGENTS.md#webos)。

同仓组件边界、引导和按需应用分发见 [uNAS 系统协议](architecture.md)。

进程信息、调度策略、实例列表和诊断复制位于「系统设置 → 内核状态」。

应用中心的签名目录和发布流程见[应用分发](app-distribution.md)。

## 目录

- `system/shell/`、`system/resources/`、`packages/`、`system/services/`：桌面、静态资源、共享组件和系统服务。
- `apps/` 与 `drivers/` 按 `app.manifest.json` 自动发现。新增模块见[系统协议](architecture.md)。
- `core/src/lib.rs`：提示词生成、严格的回复解析，以及基于 JSON 的精简 Wasm ABI。
- `registry/runtime-config.json`：公开运行开关，包含最低支持的扩展/Core 版本、已登记的扩展发布窗口和撤销的构建。扩展每次调用 Core 前读取；GitHub 不可访问时停止新任务。
- `scripts/system/build-runtime.mjs`：整理构建出的 `core.wasm`，生成含 SHA-256 的运行清单并签名。
- `scripts/system/publish-runtime.mjs`：复核签名包，上传 Release 资产并下载校验。
- `.github/workflows/` 维护原生测试、Wasm、同仓契约测试和资产发布。

## 内置应用

| 应用 | 安装 ID | 源码 |
| --- | --- | --- |
| AutoOAI | `location-check` | `apps/auto-oai/` |
| 文件管理 | `workspace-settings` | `apps/file-manager/` |
| 下载 | `fetcher` | `apps/downloads/` |

新安装先显示应用中心。桌面应用安装并启用后显示在桌面。

## Wasm Core 的职责与 ABI

AutoOAI 用 Core 生成地点核验提示词，并严格解析五张图片的模型回复。网站交互和队列由应用与驱动处理。WebKernel 在每次调用前核对发布凭证和运行配置，验证清单签名，并在加载时检查 Wasm 摘要。这样可以单独更新解析规则、按版本授权或暂停核验。下载到客户端的算法是可见的。

每次调用接收一个 JSON 请求，`op` 取值为 `version`、`prompt` 或 `parse`，无效输入返回 `null`。模块没有任何 import，不访问 Chrome API、Cookie、DOM 或网络。

## 发布 Core

1. 按 `core/rust-toolchain.toml` 安装 Rust 和 `wasm32-unknown-unknown` target。
2. 首次发布前生成用于 Core 运行时签名的 RSA 3072 位密钥对。私钥 PEM 放在仓库之外，Base64 值配置为 `core-release` Environment 的 Secret `CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64`。
3. 将对应公钥转为 SPKI DER 并做 Base64，在 uNAS 设置 Actions Variable `CORE_RUNTIME_PUBLIC_KEY_B64`。Core 发布时用它复核签名包，WebKernel 构建时将其内置。
4. 用 `core/Cargo.toml` 和 `core/Cargo.lock` 中的目标包版本创建 `core-vMAJOR.MINOR.PATCH` 稳定 Release。公开 Core 路径继续使用协议标签 `vMAJOR.MINOR.PATCH`。
5. 发布工作流先把签名包保存为 Actions artifact，再上传 `core.wasm`、`runtime-manifest.json` 和 `runtime-manifest.sig`。重跑同一次工作流会复用该签名包；已存在的资产必须与之逐字节一致，才会补传缺失资产。工作流最后下载三个已发布资产并校验，通过后才报告成功。若原签名包已不可用且重新构建结果不同，请发布新版本。
6. 扩展在执行前验证清单原始字节的签名和 Wasm 的 SHA-256。发布摘要记录源码提交、签名公钥指纹和复核后资产的 SHA-256。计划轮换按下节处理。

首次配置可在仓库外的私有目录中使用 OpenSSL 和 GitHub CLI。创建 uNAS 的 `core-release` Environment，确认 `gh` 已登录对应账号。

```sh
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out core-runtime-private.pem
openssl pkey -in core-runtime-private.pem -pubout -out core-runtime-public.pem
openssl pkey -pubin -in core-runtime-public.pem -outform DER -out core-runtime-public.der
openssl base64 -A -in core-runtime-private.pem | gh secret set CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64 --env core-release --repo Ben8368/uNAS
openssl base64 -A -in core-runtime-public.der | gh variable set CORE_RUNTIME_PUBLIC_KEY_B64 --repo Ben8368/uNAS
```

已有密钥时按下节轮换。配置完成后，安全备份本地私钥 PEM，并从普通工作目录中删除。

在 GitHub 仓库设置中，将 `core-release` Environment 限制为 Core 发布 tag，并配置审批人。发布工作流检查稳定版 Core 标签指向的提交属于 `main`。

### 计划轮换 Core 签名密钥

1. 在 WebKernel 保留当前 `CORE_RUNTIME_PUBLIC_KEY_B64`，把下一把公钥保存为 `CORE_RUNTIME_ROTATION_PUBLIC_KEY_B64`。先发布并部署同时信任两把公钥的扩展。
2. 把旧公钥设为 `CORE_RUNTIME_PREVIOUS_PUBLIC_KEY_B64`，再切换 `CORE_RUNTIME_PUBLIC_KEY_B64` 与 `core-release` Environment 私钥。发布新 Core 版本。恢复同一次发布时允许用上一把公钥复核该次工作流留存的签名包。
3. 确认新版本发布通过，再更新运行配置。过渡期内仍需恢复旧 Core 任务时保留旧公钥。旧任务结束后发布仅信任新公钥的扩展，并退役旧公钥变量。按应用分发流程独立演练应用密钥轮换。

## 维护运行配置

- Core 发布工作流成功后，将 `runtime-config.json.latestCoreVersion` 更新为已校验的版本。
- WebKernel 每次发布内核稳定版后，将发布工作流复核后的首次 `releasedAt` 和 `buildId` 分别登记到 `registry/runtime-config.json` 的 `releaseWindows[版本号]` 和 `releaseBuildIds[版本号]`，提交到 `main`。保留既有登记。每次调用 Core 都会将这两项与扩展签名凭证核对，缺少登记或不一致时暂停核验。
- 撤销扩展构建时，把该版本的 `github-release-<id>` 加入 `revokedBuildIds`。更新提示会跳过已撤销或无法确认构建 ID 的版本。
- 全局停用：把 `enabled` 设为 `false`，可在 `maintenanceMessage` 中填写提示语。

`Verify published releases` 每日检查已配置的 Wasm Core 资产、最新稳定版扩展的登记，以及该扩展需要的签名应用包。扩展租期或目录有效期剩余不超过 7 天时发出 Actions 告警。检查使用只读权限，登记仍以扩展发布摘要中的时间为准。

## 运行与授权的边界

扩展每次执行任务都会检查公开运行配置和签名清单。将 `enabled` 设为 `false`、停用 Pages 或发布不兼容的配置，都会停止新任务。签名用于核验发布来源和资产完整性。客户端运行产物可被分析。

`registry/runtime-config.json` 由 GitHub 以 HTTPS 分发。GitHub 的缓存可能延迟配置变更生效，紧急停用后应从使用端确认配置已更新。

请保护 uNAS 默认分支和 Release tag，并限制仓库写权限。只有受信任的 Core 发布工作流才能读取 `CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64`，PR 工作流不得读取。保护私钥也意味着要保护读取它的工作流代码。

## 许可证

本仓库以 GNU Affero General Public License 第 3 版（`AGPL-3.0-only`）授权。完整条款见 [LICENSE](../LICENSE)。

## 本地构建

在 uNAS 根目录使用 rustup 和 Node.js。`core/rust-toolchain.toml` 指定 Rust、组件和 Wasm 目标。构建和测试使用本地预览产物与临时密钥。

```sh
npm ci
npm run build:system
npm run build:core
npm run test:system
npm run test:contract
```

Wasm 构建产物位于 `core/target/wasm32-unknown-unknown/release/webos.wasm`。Rust 原生检查在 `core/` 下运行。

```sh
cd core
cargo fmt --all -- --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```
