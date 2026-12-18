# WebKernel

WebKernel 是 [uNAS](../README.md) 的 Chrome MV3 引导内核。扩展提供安装、恢复、包验证、调度、存储和浏览器接口。桌面、应用中心、驱动实现和后台逻辑由同仓 [WebOS](webos.md) 的签名系统镜像交付。

## 安装和升级

1. 从 uNAS 的 Pages 下载 `WebKernel-v<版本>.zip` 和同名 `.zip.sig`。使用可信渠道取得的发布公钥运行 `openssl dgst -sha256 -verify build-public.pem -signature WebKernel-v<版本>.zip.sig WebKernel-v<版本>.zip`。首版公钥可从正式 GitHub Release 下载。 [下载 `build-public.pem`](https://github.com/Ben8368/uNAS/releases/download/v0.0.1/build-public.pem)
2. 解压至固定目录，在 `chrome://extensions` 开启开发者模式，加载含 `manifest.json` 的目录。更新时使用同一安装目录、浏览器配置文件和扩展公钥，覆盖文件后重新加载。
3. 点击扩展图标。首次启动下载并验证 PAT，自动进入桌面。后续优先启动本地系统，在后台检查稳定通道。补丁或完整镜像通过校验后写入备用槽，新槽启动失败时回到可用旧槽。应用和驱动可在应用中心按需安装。
4. 启动失败时可重试或选择本地签名 PAT。直接打开 `chrome-extension://<扩展 ID>/workspace.html#recovery` 可进入恢复模式。安装器不会擦除队列、已安装应用或授权。缓存和手动安装都受有效期、兼容性和已知撤销约束。
5. 扩展自身仍由用户手动升级。已安装桌面在镜像有效期内可离线打开，应用授权与 Core 调用仍需联网。工作流启动前按提示安装并启用所需驱动，确认网站授权并遵守网站规则。遇到登录、验证或提交状态不明确时按提示核对。

## 开发

```sh
npm ci
npm run test:kernel
npm run typecheck
npm run build:kernel
```

输出为 `dist/WebKernel`。直接双击 `dist/BootDemo.html` 可演示引导流程，扩展内用 `workspace.html#demo`。演示不会下载镜像或修改存储。实际启动需要显式配置系统公钥。联调时从仓库根目录先执行 `npm run build:system`，再执行以下 PowerShell 命令。

```powershell
$env:SYSTEM_PUBLIC_KEY_B64 = Get-Content -Raw dist/preview/preview.spki
npm run build:kernel
```

加载开发版后在恢复页选择同次构建的 PAT。预览公钥每次生成，正式版拒绝预览镜像。应用目录需另配 `CORE_APP_PUBLIC_KEY_B64`。未签名的开发版无法执行需要有效发布凭证的 Core 任务。

从 uNAS 根目录构建 Wasm 后运行 `npm run test:contract`。`.product` 只用于契约测试。`npm run test:browser` 用临时密钥和合成页面验收 Chromium 引导流程，环境变量 `PLAYWRIGHT_MODULE` 和 `CHROMIUM_EXECUTABLE` 可指定本地工具。

## 发布

在 `kernel-release` 环境保存 RSA 私钥 Secret `BUILD_SIGNING_PRIVATE_KEY_B64`，使用 PEM 的 Base64。公钥使用 RSA SPKI DER 的 Base64，各用途独立，最少 2048 位。

| 变量 | 用途 |
| --- | --- |
| `CHROME_EXTENSION_PUBLIC_KEY_B64` | 固定扩展 ID |
| `SYSTEM_PUBLIC_KEY_B64` | 系统镜像及稳定通道 |
| `CORE_APP_PUBLIC_KEY_B64` | 应用、驱动适配包和目录 |
| `CORE_RUNTIME_PUBLIC_KEY_B64` | Wasm Core 签名 |
| `CORE_APP_ROTATION_PUBLIC_KEY_B64`、`CORE_RUNTIME_ROTATION_PUBLIC_KEY_B64` | 可选的轮换公钥 |

先发布可验证的系统通道。每 28 天从 `main` 构建签名 ZIP 并下载复核。`kernel/package.json` 中的版本已登记时，工作流会先递增补丁版本。需要指定新版本时可先在 `kernel/` 使用 `npm version <版本> --no-git-tag-version`，再提交到 `main`。凭证 schema 4 绑定源码提交，项目名为 `webkernel`。工作流将发布版本和日期 Release 的首次发布时间、构建 ID、标签写入同一个登记提交。

正式 ZIP 附带 [AGPL-3.0-only 许可证](../LICENSE)。


## 宿主接口

- `kernel/ipc/registry.ts` 定义系统调用的版本、能力、权限及输入输出。SDK 3 请求使用 `version: 1` 和 `input`。沙箱使用独立消息通道，内核只向已授权实例提供已注册的能力。
- `kernel/ipc/workspace-ipc.ts` 仅接收扩展自身工作台顶层文档的 IPC。浏览器授权由 `kernel/security/permissions.ts` 管理，包签名和完整性由 `kernel/security/signed-distribution.ts` 验证。
- `kernel/runtime/instances.ts` 在每个工作台文档内按应用 ID 管理实例。实例停止时通知子任务，并按登记的反向顺序释放资源。只读分组任务在组间检查点挂起，恢复时从已保存的进度继续。
- `kernel/runtime/task-runtime.ts` 与 `kernel/runtime/power.ts` 提供工作流调度、恢复闹钟及任务租约。Core 签名和 Wasm 校验在 `kernel/loader/core-client.ts`。
- `kernel/hal/matrix.ts` 提供浏览器能力诊断，分别报告宿主版本、接口、权限声明和当前授权。站点访问需再核验来源。版本对照以实际调用的方法或字段为准，见 [Chrome 扩展 API 参考](https://developer.chrome.com/docs/extensions/reference/api)。

组件修改约定见 [根目录的 WebKernel 开发约定](../AGENTS.md#webkernel)。系统镜像、沙箱与应用接口见[系统架构](architecture.md)。

## 桌面诊断日志

从 WebOS 桌面打开「日志」。可以按等级和模块筛选，从「更多」导出当前筛选结果。日志跟随 WebOS 内置应用发布，数据保存在当前浏览器配置中，最近保留 300 条。小红书采集记录搜索开始、响应状态、封面匹配和失败类别，AutoOAI 记录任务失败。记录不含搜索词、图片、响应正文、链接、Cookie 或令牌。

通过「更多 → 扩展连接」，填写获准读取日志的 Chrome 扩展 ID。授权保存在当前配置中，每次读取都会重新检查。调用方从自己的扩展页面或后台服务发送只读消息，撤销授权后调用会被拒绝。

WebOS 无法启动或回退到没有「日志」的版本时，可在 WebKernel 恢复页（`chrome-extension://<扩展 ID>/workspace.html#recovery`）点击「撤销日志扩展授权」。恢复页显示当前授权的扩展 ID，发现授权已在其他窗口更改时会要求重新核对。

```js
const result = await chrome.runtime.sendMessage(webKernelExtensionId, {
  type: 'unas.logs.read.v1',
  after: 0,
  limit: 100,
});
```

成功时返回 `{ ok: true, entries }`。记录按 `sequence` 升序排列，下一次读取时把最后一条的 `sequence` 作为 `after`。`limit` 为 1 至 300，默认 100。清空保留序号递增。调用方可以保存返回值用于本地调试。
