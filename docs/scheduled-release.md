# GitHub 定期发布

[定期发布工作流](../.github/workflows/scheduled-release.yml) 每天北京时间 03:17 从 `main` 运行。按 GitHub 记录的运行创建时间换算北京时间。每个日期只有一个 Release，月初优先于周一，周一优先于普通日期。

| 日期 | Release 标签 | 附件 | 发布状态 |
| --- | --- | --- | --- |
| 普通日期 | `daily-YYYY-MM-DD` | 应用及网站适配包 WPK、独立驱动 JSON | 预发布 |
| 每周一 | `weekly-YYYY-MM-DD` | 当日全部包、WebOS PAT | 预发布 |
| 每月 1 日 | `v<内核版本>` | 当日全部包、WebOS PAT、WebKernel ZIP 和 ZIP 签名 | 稳定版，完成后标为 Latest |

例如 2027 年 2 月 1 日是周一，当天只发布月度稳定版。Wasm Core 仍按[独立流程](webos.md#发布-core)发行。

## 构建和签名

1. 在 `main` 上运行测试和类型检查。应用、驱动分别使用 `app-release`、`driver-release`，读取并验签 `apps-stable` 和 `drivers-stable`。已撤销包或已发布同版本内容变化会阻止发布。修改应用、适配包或驱动内容后，应先提高对应清单版本，并运行 **Sign app distribution** 或 **Sign driver distribution** 更新签名目录，再启动定期发布。
2. 周版和月版创建指向本次源码提交的 `os-vbundle-YYYY-MM-DD` 标签，调度同一工作流的系统任务。它在 `system-release` 签名，核对 `os-stable` 的撤销记录，只返回 PAT。该标签不单独创建 Release。PAT 使用 `system/package.json` 版本，以发布日期北京时间零点的毫秒时间戳为序号，重跑保持不变。
3. 汇总任务核对文件清单，在草稿中补传缺少的文件，再逐项下载比对字节和 SHA-256。通过后公开 Release。日版和周版不替换 Latest。
4. 月版使用 `kernel/package.json` 中尚未登记的新版本。当前版本已登记时，工作流先向 `main` 提交一次补丁号递增，如 `0.0.1` 升至 `0.0.2`。内核标签指向该版本提交。应用、驱动和 PAT 来自递增前的同一份产品源码。
5. 内核凭证依赖首次公开时间及 Release ID。月版先显示“内核签名中”，再按正式标签调度 [Publish WebKernel](../.github/workflows/kernel-release.yml)。Windows 任务核对标签、提交、发布状态和有效期，使用 `kernel-release` 签名并将 ZIP 和签名补入同一 Release。复核后向 `main` 提交 `registry/runtime-config.json` 的新增登记，保留已有时间、构建 ID 和撤销记录。最后标记 Latest 并调度 Pages。

## 启用和维护

- 工作流合入默认分支 `main` 后生效。沿用四个签名环境及各自密钥，分支和标签限制分别为 `main`、`main`、`os-v*`、`v*`。汇总任务需获准写入 Release、标签、月版的版本和登记提交，并调度工作流。月版需要允许向已公开 Release 补传附件。
- 在 Actions 选择 **uNAS 定期发布**，从 `main` 手动运行可补发当天的合集。跨日恢复请重跑原运行，复用原日期和提交。遇到同名不同内容的资产或已占用标签会停止，禁止覆盖。若月版已标记 Latest，只有 Pages 部署失败，修复原因后单独运行 **Deploy uNAS downloads**。
- 若运行报告应用或驱动包未登记在当前签名目录，先从 `main` 运行对应的签名分发工作流，序号须大于当前目录序号。目录发布完成后重跑原定期发布运行。被目录撤销的包不能通过此流程发布。
- 合集提供 GitHub Release 下载，沿用[应用分发](app-distribution.md)、[驱动分发](driver-distribution.md)和系统稳定通道的独立上线流程。合集不会更新或续签 `apps-stable`、`drivers-stable` 和 `os-stable`。应用和驱动在线目录须在 30 天有效期内另行续签。应用目录过期会阻止 Pages 部署。
- 内核授权窗口仍严格为 30 天。相邻两次月版可能相隔 31 天，期间需要连续使用后台核验时，应在到期前按 [WebKernel 发布流程](webkernel.md#发布)补发并登记新版本。
