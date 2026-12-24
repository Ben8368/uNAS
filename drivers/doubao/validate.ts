import { readOperations } from '@webos/driver-sdk/site-adapters';
import type { VisionAdapter, VisionNetwork, VisionQueryField } from '@webos/driver-sdk/contracts';

export const origin = 'https://www.doubao.com';

const key = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_]{1,64}$/.test(value);
const sourceName = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_]{1,64}$/.test(value);
const pathFields = (value: unknown, max: number) => Array.isArray(value) && value.length > 0 && value.length <= max && value.every(key);

function queryFieldsFrom(value: unknown): VisionQueryField[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) throw new Error('豆包网络接口配置无效。');
  const names = new Set<string>();
  const fields = value.map((item: any): VisionQueryField => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !key(item.name) || names.has(item.name))
      throw new Error('豆包网络接口配置无效。');
    names.add(item.name);
    if (item.source === 'window' && pathFields(item.path, 8)) {
      return { name: item.name, source: 'window', path: [...item.path] };
    }
    if (item.source === 'cookie' && sourceName(item.key)) {
      return { name: item.name, source: 'cookie', key: item.key };
    }
    if (item.source === 'storage' && sourceName(item.key) && key(item.field)) {
      return { name: item.name, source: 'storage', key: item.key, field: item.field };
    }
    if (item.source === 'timeZone' || item.source === 'tabId' || item.source === 'os') {
      return { name: item.name, source: item.source };
    }
    throw new Error('豆包网络接口配置无效。');
  });
  return fields;
}

function networkFrom(operations: any): VisionNetwork {
  const service = operations?.uploadService;
  const request = operations?.conversationRequest;
  const body = operations?.prepareBody;
  const fields = operations?.userIdFields;
  const valid = operations?.prepare === '/alice/resource/prepare_upload' && operations?.completion === '/chat/completion'
    && operations?.conversation === '/im/conversation/batch_get' && operations?.gateway === '/top/v1'
    && operations?.uploadPrefix === '/upload/v1/' && operations?.pagePath === '^/chat(?:/[\\w-]+)?/?$'
    && typeof operations?.completionQuery === 'string' && /^[A-Za-z0-9_=&.%+-]{1,500}$/.test(operations.completionQuery)
    && body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 3
    && body.tenant_id === '5' && body.scene_id === '5' && body.resource_type === 2
    && service && service.name === 'imagex' && service.region === 'cn-north-1' && service.version === '2018-08-01'
    && service.applyAction === 'ApplyImageUpload' && service.commitAction === 'CommitImageUpload'
    && service.fallback === 'true'
    && Array.isArray(fields) && fields.length === 7 && fields.every(key)
    && pathFields(operations?.botIdFields, 8)
    && request && request.cmd === 1111 && request.channel === 2 && request.version === '1'
    && key(request.uplink) && key(request.downlink) && request.recent === 20
    && operations.messageBlock === 10000;
  if (!valid) throw new Error('豆包网络接口配置无效。');
  return {
    origin, pagePath: operations.pagePath,
    prepare: operations.prepare, completion: operations.completion, conversation: operations.conversation,
    gateway: operations.gateway, uploadPrefix: operations.uploadPrefix, completionQuery: operations.completionQuery,
    completionQueryFields: queryFieldsFrom(operations.completionQueryFields),
    prepareBody: { tenant_id: '5', scene_id: '5', resource_type: 2 },
    uploadService: {
      name: 'imagex', region: 'cn-north-1', version: '2018-08-01',
      applyAction: 'ApplyImageUpload', commitAction: 'CommitImageUpload', fallback: 'true',
    },
    userIdFields: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'accountInfo', 'data', 'user_id'],
    botIdFields: [...operations.botIdFields],
    conversationRequest: {
      cmd: 1111, channel: 2, version: '1',
      uplink: request.uplink, downlink: request.downlink, recent: 20,
    },
    messageBlock: 10000,
  };
}

export function validate(source: string, id: string): VisionAdapter & { network: VisionNetwork } {
  const operations = readOperations(source, 'doubao', origin);
  if (id !== 'doubao-adapter') throw new Error('豆包网络接口配置无效。');
  const network = networkFrom(operations);
  return { id, origin, editor: '', send: '', composer: '', attachments: '', reply: '', network };
}

export const networkConfig: VisionNetwork = networkFrom({
  prepare: '/alice/resource/prepare_upload', completion: '/chat/completion', conversation: '/im/conversation/batch_get',
  gateway: '/top/v1', uploadPrefix: '/upload/v1/', pagePath: '^/chat(?:/[\\w-]+)?/?$',
  completionQuery: 'device_platform=web&doubao_device_platform=web&language=zh&pkg_type=release_version&samantha_web=1&use-olympus-account=1&version_code=20800&web_platform=desktop',
  completionQueryFields: [
    { name: 'aid', source: 'window', path: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'aid'] },
    { name: 'real_aid', source: 'window', path: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'aid'] },
    { name: 'device_id', source: 'window', path: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'launchCore', 'web_id'] },
    { name: 'pc_version', source: 'window', path: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'pc_version'] },
    { name: 'doubao_pc_version', source: 'window', path: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'pc_version'] },
    { name: 'fp', source: 'cookie', key: 's_v_web_id' },
    { name: 'region', source: 'cookie', key: 'flow_user_country' },
    { name: 'sys_region', source: 'cookie', key: 'flow_user_country' },
    { name: 'tea_uuid', source: 'storage', key: '__tea_cache_tokens_497858', field: 'user_unique_id' },
    { name: 'tz_name', source: 'timeZone' },
    { name: 'web_id', source: 'storage', key: '__tea_cache_tokens_497858', field: 'web_id' },
    { name: 'web_tab_id', source: 'tabId' },
    { name: 'os', source: 'os' },
  ],
  botIdFields: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'actionBarBriefList', 'request', 'bot_id'],
  prepareBody: { tenant_id: '5', scene_id: '5', resource_type: 2 },
  uploadService: {
    name: 'imagex', region: 'cn-north-1', version: '2018-08-01',
    applyAction: 'ApplyImageUpload', commitAction: 'CommitImageUpload', fallback: 'true',
  },
  userIdFields: ['_ROUTER_DATA', 'loaderData', 'chat_layout', 'chat_layout', 'accountInfo', 'data', 'user_id'],
  conversationRequest: {
    cmd: 1111, channel: 2, version: '1',
    uplink: 'batch_get_conv_info_uplink_body', downlink: 'batch_get_conv_info_downlink_body', recent: 20,
  },
  messageBlock: 10000,
});