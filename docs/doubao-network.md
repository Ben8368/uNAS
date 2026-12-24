# 豆包网络适配记录

豆包的 DOM 上传、模拟粘贴和 React 组件状态读取已移除。小红书搜索通过观察当前搜索页的网络响应获取结果。

## 已确认

| 请求 | 来源 | 说明 |
| --- | --- | --- |
| POST /alice/resource/prepare_upload | 正常上传的脱敏记录 | 请求字段为 tenant_id、scene_id、resource_type，响应含 service_id、upload_host 和临时上传授权 |
| GET /top/v1，Action=ApplyImageUpload | 上传过程观察 | 获取上传地址 |
| POST /upload/v1/... | 正常上传的脱敏记录 | 上传图片内容 |
| POST /top/v1，Action=CommitImageUpload | 正常上传的脱敏记录 | 确认上传结果 |
| POST /chat/completion | 已有适配代码 | 创建会话，返回事件流 |

## 当前限制

脱敏记录没有保留 scene_id 和 resource_type 的实际值。上传协议接入还需要确认正常会话使用的参数、临时授权的 SDK 接法及五张图片与任务的对应关系。历史会话查询响应结构也尚未验证。

当前适配在执行鉴定前暂停，不发送上传或生成请求。恢复前应先确认协议并实现网络上传和只读会话查询，校验授权及检查点，再用一个地点核对提交次数、积分和成品。不得保存 Cookie、签名或临时令牌。
