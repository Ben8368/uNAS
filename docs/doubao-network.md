# 豆包与小红书网络适配记录

豆包的页面操作、模拟粘贴、弹窗点击和 React 状态读取已全部移除，改为通过站点正常接口完成图片上传、发送和会话读取；小红书的搜索封面读取改为观察搜索接口响应。内核只提供站点无关的通用网络操作，具体接口配置由各驱动的 `site-adapter.json` 声明并在内核重新校验。

## 豆包接口

| 请求 | 说明 |
| --- | --- |
| `POST /alice/resource/prepare_upload` | 请求 JSON：`tenant_id="5"`、`scene_id="5"`、`resource_type=2`。响应返回 `service_id`、`upload_path_prefix`、`upload_host` 与临时上传授权 `upload_auth_token`（`access_key`、`secret_key`、`session_token`、`current_time`）。 |
| `GET /top/v1?Action=ApplyImageUpload` | 使用临时授权按 AWS Signature V4 签名（`X-Amz-Date`、`x-amz-security-token`、`Authorization: AWS4-HMAC-SHA256 ...`，scope 为 `cn-north-1/imagex/aws4_request`）。查询参数包含 `ServiceId`、`Version`、`FileSize`、`FileExtension`（带前导点，如 `.png`）、`NeedFallback=true` 和随机 `s`。响应 `Result.UploadAddress` 提供 `StoreInfos[0].StoreUri`、`StoreInfos[0].Auth`、`UploadHosts[0]` 与 `SessionKey`。 |
| `POST https://{UploadHosts[0]}/upload/v1/{StoreUri}` | 直传图片字节。请求头 `Authorization=StoreInfos[0].Auth`、`Content-CRC32` 为 8 位零填充十六进制 CRC32、`X-Storage-U=encodeURIComponent(user_id)`、`Content-Type: application/octet-stream`。响应 `code` 必须为 `2000`，返回的 `data.crc32` 与本地值一致。 |
| `POST /top/v1?Action=CommitImageUpload` | 查询参数仅 `Action`、`Version`、`ServiceId`；请求 JSON `{SessionKey}`，同样使用临时授权签名，并带 `X-Amz-Content-Sha256`。响应要求 `Results[0].UriStatus` 为 `2000`，图片标识优先取 `PluginResult[0].ImageUri`，其次 `Results[0].ImageUri` 或 `Results[0].Uri`。 |
| `POST /chat/completion` | 查询参数由驱动配置的静态部分与页面动态参数合并：`aid`、`real_aid`、`device_id` 取自 `_ROUTER_DATA` 的 `chat_layout`，`pc_version`/`doubao_pc_version` 取自同一结构的 `pc_version`，`fp` 取自 `s_v_web_id` Cookie，`region`/`sys_region` 取自 `flow_user_country` Cookie，`tea_uuid`/`web_id` 取自 `__tea_cache_tokens_497858` 本地存储，`tz_name` 取浏览器时区，`web_tab_id` 每次随机生成；`version_code=20800` 等静态值在配置中维护。请求体的 `client_meta.bot_id` 从 `actionBarBriefList.request.bot_id` 读取后写入。 |
| `POST /im/conversation/batch_get` | 只读查询原会话。请求信封 `cmd=1111`、随机 `sequence_id`、`channel=2`、`version="1"`，`uplink_body.batch_get_conv_info_uplink_body` 携带 `conversation_id`、`recent_message_count_per_conv=20`。响应 `status_code=0` 后读取 `downlink_body.batch_get_conv_info_downlink_body.conversation_info_list[].messages[]`。 |

- 登录账号编号取自页面渲染数据 `window._ROUTER_DATA.loaderData.chat_layout.chat_layout.accountInfo.data.user_id`，只接受数字编号；不读取或导出 Cookie 凭据内容。
- `/chat/completion` 请求体与网页版 3.51.1 的真实请求一致：附件块 `block_type=10052` 的附件使用 `type=1`、`identifier`、`image.name`、`image.uri`、`image.image_ori`（`url`、`width`、`height`、`format`、`url_formats`）、`parse_state`、`review_state`、`upload_status`、`progress`、`src`；文本块 `block_type=10000` 带 `pc_event_block`，块级字段 `meta_info`、`extra_info`、`append_fields` 使用站点当前结构。`option` 携带 `agent_mode=1`、`need_deep_think=10001`、`conversation_init_option`、`conversation_init_ext`、`model_config`、`aggregate_params`、`general_task_param` 等字段，`ext` 同步写入字符串化的任务与会话选项。
- 流式响应先收到 `SSE_ACK`（取 `ack_client_meta.conversation_id`），随后可能收到多个 `SSE_REPLY_END`（`end_type=1/2/3`）；只有 `end_type=1` 标记完成，后续的 2/3 不覆盖完成状态。
- 会话读取优先解析 `content_blocks_v2` 中 `block_type=10000` 且无 `parent_id` 的 `text_block.text`，兼容 `content_blocks[].content_obj.text`；真实 `batch_get` 响应以消息级 `content` 字符串返回 JSON（文本在 `content.text`），因此增加该结构的回退解析。`user_type=2` 视为 AI 回复，按 `create_time` 取最新一条。
- 发送请求中附件的 `uri` 使用上传接口返回的图片标识，尺寸由驱动从图片字节头解析，图片标识与五张图片一一对应。

## 小红书接口

- 搜索页由内核以受控标签页打开，页面只触发一次正常搜索请求；内核注册的页面脚本以只读方式记录 `POST https://so.xiaohongshu.com/api/sns/web/v2/search/notes` 的响应，不修改请求、不读取页面 DOM。真实页面请求地址可能为协议相对地址 `//so.xiaohongshu.com/api/sns/web/v2/search/notes` 或带 `?source=web_search_result_notes`，观察脚本按解析后的来源与路径匹配。
- 真实登录页面的请求体包含 `keyword`、`page`、`page_size`、`search_id`、`sort`、`note_type`、`ext_flags`、`filters`、`geo`、`image_formats` 与 `session_id`；响应正文顶层为 `code=0`、`success=true`、`msg`、`data`，`data` 含 `has_more`、`items`、`request_dqa_instant`。
- 响应中仅接受 `code=0`、`success` 非 `false` 的图文笔记（`model_type=note` 且 `note_card.type=normal`）；跳过 `hot_query`、`note_card.type=video` 和广告项，按 `id` 与封面地址去重，`noteUrl` 按公开路由 `/explore/<id>` 构造。HTTP 429 或结构异常上报为响应无效。
- 真实图文笔记的封面在 `note_card.cover.url_default` 与 `url_pre`，当前返回 `http://sns-webpic-qc.xhscdn.com/...`，解析时转为 HTTPS 后下载；`note_card.image_list[0].info_list` 中 `image_scene=WB_DFT` 的 `url` 作为回退封面来源。`note_card.display_title` 为标题。

## 授权与校验

- 内核新增站点无关的 `vision.upload`、`vision.request`、`vision.read`：每次调用检查任务标签页仍由任务持有、未被激活或固定、页面来源与当前路径符合 `ai.vision.v1` 授权范围，重新确认 Core 就绪，并按白名单校验驱动声明的接口配置与请求大小。
- 驱动只在 `site-adapter.json` 中声明接口路径、上传参数、签名服务信息、查询参数绑定、用户与机器人编号字段和会话信封字段；`validate.ts` 严格校验后随系统调用传入内核，内核再逐字段重建配置。
- 临时上传授权只在任务页面主世界的单次调用内存中使用，不写入存储、日志或任务快照；不保存 Cookie、令牌、签名结果或上传临时凭据。
- 不重放请求、不伪造认证签名、不绕过站点风控；接口状态或归属无法确认时按错误暂停并保留已有结果。

## 验证方式

- `npm run test:system` 覆盖豆包网络上传的请求顺序、CRC32、AWS4 签名头、错误分支、SSE 解析和会话消息选择，以及小红书接口校验。
- `npm run test:kernel` 覆盖驱动与内核接口配置校验、任务标签页所有权和授权边界。
- `npm run test:browser` 使用本地模拟站点验证完整链路：豆包准备上传、五次申请上传地址与直传、确认上传、按动态查询参数与请求体发送事件流、按服务端会话地址读取回复；小红书搜索页响应观察与封面下载。

## 真实账号验证结果

已使用真实登录的豆包账号在任务页面主世界完成验证（使用真实账号请求时临时凭据不写入仓库）：

- 五图上传完整链路成功：`prepare_upload` → `ApplyImageUpload` → TOS 直传 → `CommitImageUpload`，每张图片返回真实图片标识。
- 修正 AWS4 签名与带点 `FileExtension` 后，使用驱动生成的请求体与动态查询参数调用 `/chat/completion` 成功；`SSE_ACK` 返回新会话编号，流中同时出现 `SSE_REPLY_END` 的 `end_type=1/2/3`，完成状态只认 `end_type=1`。
- 使用新会话编号调用 `/im/conversation/batch_get` 成功读取真实回复；真实响应采用消息级 `content` JSON 字符串，解析结果为“收到”。
- 已确认的差异：原实现按火山引擎 V4 签名头与无前导点扩展名会被服务端拒绝；原 `completionQuery` 的 `version_code=200800` 与缺失页面参数不符合当前网页版请求；原请求体缺少 `model_config`、`aggregate_params`、`general_task_param` 等字段会被服务端以 `common invalid param` 拒绝，原附件对象结构也不符合当前协议。

已使用真实登录的小红书账号在内置浏览器页面主世界完成验证：

- 搜索页真实请求为 `POST //so.xiaohongshu.com/api/sns/web/v2/search/notes`（带 `?source=web_search_result_notes`），请求体包含筛选条件与 `image_formats:["jpg","webp","avif"]`；成功响应为 `code=0`、`success=true`，响应长度约 85 KB，`data.items` 中同时包含 `model_type=note` 图文（17 项）、视频（3 项）和 `hot_query` 热词项。
- 真实响应字段：图文项 `id`、`model_type`、`note_card.type=normal`、`note_card.display_title`、`note_card.cover.url_default`/`url_pre`、`note_card.image_list[0].info_list[].image_scene=WB_DFT`；`cover.url_default` 为 `http://sns-webpic-qc.xhscdn.com/...`，改用 HTTPS 后 GET 返回 `200 image/webp`（约 79 KB）。
- 按当前解析逻辑对真实响应核对：20 条中过滤 3 条视频后得到 17 张独立图文封面，`id` 均为 24 位十六进制，未出现缺少封面、非法域名或重复封面；真实响应结构已按抓包结果补充回退解析与测试。
- 无登录态时直接调用搜索接口返回 `HTTP 406`/`code=-1`，搜索页弹出登录层；登录后页面正常发出搜索请求并返回上述响应。

## 尚未真实验收的项目

- 上传接口返回的 `upload_path_prefix`、`upload_host` 是否可用于替代固定路径或优化上传；`X-Storage-U` 携带用户编号是否必需。
- 真实服务端返回的 `current_time` 与服务端时间偏差，以及上传失败时 `ApplyImageUpload` 的 `NeedFallback` 回退路径。
- 是否存在上传前的 `/alice/resource/register` 优化路径或额外的图片预处理接口。