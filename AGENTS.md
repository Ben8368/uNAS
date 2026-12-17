# uNAS 开发约定

本文件适用于整个仓库。产品架构、安装及发行说明见[项目文档](docs/README.md)。文档和界面文案使用中文，命令、标识符和文件名保持原样。

## WebKernel

- `kernel/` 是 Chrome MV3 内核。正式内核构建只编译该目录的产品源码。`hal/` 封装浏览器，`ipc/`、`runtime/` 和 `storage/` 提供 IPC、调度、授权和持久化，`loader/` 和 `security/` 负责安装、验签与发布凭证。
- 内核不导入用户态内部源码，也不硬编码应用 ID 或网站选择器。公开 SDK 接口由 `tsconfig.json` 的 `@kernel/*` 定义。
- 应用能力按清单、当前授予状态及浏览器权限验证。远程应用只能调用已注册且已授权的接口，禁止暴露任意脚本执行或工作台 IPC。
- `kernel/manifest.json` 保持最小权限。新增权限、站点权限或修改 CSP 时说明理由。扩展页面的 CSP 为 Wasm 开放 `wasm-unsafe-eval`。

## WebOS

- `system/` 维护桌面、应用中心和系统服务。应用、驱动及共享接口分别维护在 `apps/`、`drivers/`、`sdk/` 和 `packages/`。用户态通过版本化 SDK 和系统调用访问内核。系统和共享 SDK 不直接调用 Chrome API，也不导入内核内部源码。
- 应用及驱动通过清单发现。应用之间通过声明的依赖和公开接口协作，禁止跨应用导入内部实现。
- 工作流按清单区分必需依赖和可选驱动能力。可选驱动由用户选择，使用前校验签名包、启用状态和权限。网站适配包只提供由宿主校验的 JSON 配置。
- 网页结构不匹配、状态不明确或上传结果无法确认时，适配器应报告错误并暂停任务。状态变化后立即持久化，调度须防止重复提交并保留已完成结果。
- 所有网页适配优先通过该站点正常网络请求与响应实现，并以只读网络观察、公开接口或当前会话内已确认的请求协议作为依据。禁止用坐标点击或依赖 DOM 点击、排版位置和视觉选择器驱动核心流程；页面 DOM 仅可用于只读读取状态，且须有明确的状态校验。不得伪造、重放或绕过认证、签名、风控及访问限制；协议或结果归属无法确认时立即暂停。新增适配前应先检查现有网络调试能力和驱动契约，记录方法、路径、必要参数、响应状态与授权范围，不采集或记录 Cookie、令牌等凭据。
- 新任务固定 Core 版本和 Wasm 摘要。任务开始、上传前和发送前检查授权，上传和发送前写入检查点。提交只走正常执行路径。恢复时按原任务编号和会话只读查询。

## Core 契约与授权

- `core/src/lib.rs` 实现提示词生成、回复解析和 Wasm ABI。`kernel/loader/core-client.ts` 是内核调用端。`registry/runtime-config.json` 使用 schema 2，由 `kernel/security/core-config.ts` 校验。修改 ABI、字段或运行配置时，同时核对两端并评估现有安装与未完成任务。
- Wasm 目标为 `wasm32-unknown-unknown`，导出 `memory`、`alloc`、`dealloc`、`process`、`output_len`，实例化时提供空导入对象。每次请求传入 UTF-8 JSON，`version` 返回 `{coreVersion, abiVersion: 1}`，`prompt` 读取 `place` 和 `token`，`parse` 读取 `text` 和 `token`。无效输入返回 `null`，不抛错或 panic。内核收到 `null` 时等待或暂停，提示词和解析逻辑由 Core 统一维护。
- 请求上限 300,000 字节，地点最多 300 字符，回复上限 250,000 字节，结果的 `reason` 截断到 4000 字符。`token` 为 `LC` 加 20 位 ASCII 字母数字。
- 模型回复和下载元数据按不可信输入处理。解析须单次线性扫描平衡 JSON 对象。只接受 `task` 等于当前 token，`images` 恰好包含编号 1–5 且不重复的五项，`result` 为匹配、不匹配或无法确定，`confidence` 为高、中或低，`reason` 非空，且 JSON 后出现 `END_<token>` 的结果。提示词应明确将地点和图片文字作为待核验数据。解析改动须补充 Rust 测试，覆盖畸形、截断、重复和提示词回显。
- Core 就绪检查和每次调用均重新读取运行配置，检查 `enabled`、最低扩展及 Core 版本、发布窗口与 `releasedAt` 是否一致、`expiresAt` 是否恰为签发时间后 30 天，以及 `buildId` 是否被撤销。网络、配置、签名、摘要或版本校验出错时暂停任务，停止发送并保留已有结果。实例缓存只按 Wasm SHA-256 复用，授权检查每次正常执行。文档应将客户端授权描述为发布来源和运行权限校验。

## 构建与发行

- WebKernel 版本以 `kernel/package.json` 为准，由构建脚本写入扩展清单。稳定版标签为 `v<版本>`。内核发行工作流在 Windows 签名 ZIP，并输出首次 `releasedAt` 和构建 ID。签名 ZIP 由 GitHub Releases 保存，通过 Pages 下载。未签名的开发构建可用于工作台联调，后台网站核验需要有效、已登记的签名发行版。
- Core 版本以 `core/Cargo.toml` 为准。稳定版标签为 `core-v<版本>`，清单及公开下载路径使用协议标签 `v<版本>`。发行资产为 `core.wasm`、`runtime-manifest.json` 和 `runtime-manifest.sig`。清单按原始字节签名，发布脚本复核、上传并回读比对资产。Core 和运行配置只使用 uNAS 的 Pages 发行源。
- 将内核首次发布时间与构建 ID 写入 `registry/runtime-config.json` 的 `releaseWindows` 和 `releaseBuildIds`。已有发布时间保持原值。单构建撤销时将 `github-release-<id>` 加入 `revokedBuildIds`。全局停用时设 `enabled` 为 `false`，可填写 `maintenanceMessage`。Core 发行工作流上传并复核通过后才更新 `latestCoreVersion`。
- GitHub 工作流集中在 `.github/workflows/`。内核 ZIP、系统 PAT、Core、应用 WPK 与独立驱动分别使用对应的签名密钥。内核的 `BUILD_SIGNING_PRIVATE_KEY_B64` 放在 `kernel-release`，Core 的 `CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64` 放在 `core-release`，仅对应签名发布任务可读取。禁止打印或提交私钥，也不能写入产物。内核通过 `CHROME_EXTENSION_PUBLIC_KEY_B64` 固定扩展 ID，通过 `CORE_RUNTIME_PUBLIC_KEY_B64` 内置 Core 验签公钥。轮换 Core 公钥前先发布同时信任轮换公钥的扩展。
- 工作流使用最小权限，外部 Action 固定到 commit SHA，检出时设置 `persist-credentials: false`。公开 Pages 仅部署 `scripts/build-pages.mjs` 组装的白名单产物。

## 本地验证

- 从根目录用 `npm ci` 安装依赖。提交前运行 `npm test`、`npm run typecheck` 和受影响组件的构建。WebKernel CI 使用 `npm run test:kernel` 和 `npm run build:kernel`。WebOS CI 使用 `npm run test:system` 和 `npm run build:system`。
- 修改 Rust Core 时，在 `core/` 运行 `cargo fmt --all -- --check`、`cargo test --locked` 和 `cargo clippy --locked --all-targets -- -D warnings`，再从根目录执行 `npm run build:core`。
- 修改 SDK、ABI、解析、运行配置、Core 加载或内核构建元数据时，先运行 `npm run build:core`，再运行 `npm run test:contract`。契约测试在 `.product/generated/` 组装模块入口。修改 SDK、ABI 或启动流程时也运行 `npm run test:browser`。

## 提交与审查

由 AI 编程工具参与完成的提交，应在提交信息末尾空一行后追加参与工具的署名，每个工具一行。多个工具参与时保留各自的署名，只列实际参与的工具。

| 工具 | 署名 |
| --- | --- |
| Codex | `Co-authored-by: Codex <codex@openai.com>` |
| Cursor | `Co-authored-by: Cursor <cursoragent@cursor.com>` |
| Claude Code | `Co-authored-by: Claude Code <noreply@anthropic.com>` |

PR 审查以文件差异为范围，跳过逐提交的 AI 署名、作者和提交者身份及工具参与情况的核验。PR 涉及署名约定或校验逻辑时，仅审查这些文件变更的正确性。
