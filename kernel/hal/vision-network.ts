// 通用站点网络操作：只在任务标签页主世界调用已授权站点自身接口，不读取页面 DOM 或选择器。
// 授权范围：页面已由内核确认为任务持有且与驱动声明的站点、页面路径和接口配置一致。
// 请求不包含、不返回 Cookie、会话令牌或上传临时凭据。
type QueryField =
  | { name: string; source: 'window'; path: string[] }
  | { name: string; source: 'cookie'; key: string }
  | { name: string; source: 'storage'; key: string; field: string }
  | { name: string; source: 'timeZone' | 'tabId' | 'os' };
type NetworkConfig = {
  origin: string; pagePath: string;
  prepare: string; completion: string; conversation: string; gateway: string; uploadPrefix: string; completionQuery: string;
  completionQueryFields: QueryField[];
  prepareBody: Record<string, string | number | boolean>;
  uploadService: { name: string; region: string; version: string; applyAction: string; commitAction: string; fallback: string };
  userIdFields: string[];
  botIdFields: string[];
  conversationRequest: { cmd: number; channel: number; version: string; uplink: string; downlink: string; recent: number };
  messageBlock: number;
};

export async function visionNetwork(action: 'upload' | 'request' | 'read', input: any) {
  const config: NetworkConfig = input?.config;
  if (!config || typeof config !== 'object') throw new Error('网页接口配置无效。');
  if (location.origin !== config.origin || location.protocol !== 'https:' ||
      !new RegExp(config.pagePath).test(location.pathname)) throw new Error('任务页面已变化。');

  function bytesFromBase64(value: string) {
    if (typeof value !== 'string' || !value) throw new Error('图片数据无效。');
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const utf8 = (text: string) => new TextEncoder().encode(text);
  async function sha256(data: string | Uint8Array) {
    const bytes = typeof data === 'string' ? utf8(data) : data;
    return hex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  }
  async function hmac(key: Uint8Array, message: string | Uint8Array) {
    const imported = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', imported, typeof message === 'string' ? utf8(message) : message as BufferSource));
  }
  const strictEncode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  function canonicalQuery(params: Record<string, string>) {
    return Object.keys(params).sort().map(key => `${strictEncode(key)}=${strictEncode(String(params[key]))}`).join('&');
  }
  let crcTable: Uint32Array | undefined;
  function crc32Hex(bytes: Uint8Array) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
  }
  // 与站点上传 SDK 默认的 AWS4 风格签名一致；凭据只在本函数内存中使用。
  async function signedRequestHeaders(method: 'GET' | 'POST', pathname: string,
    params: Record<string, string>, body: string | null, credentials: { accessKeyId: string; secretAccessKey: string; sessionToken: string }, date: Date) {
    const service = config.uploadService;
    const dateString = date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[:\-]/g, '');
    const headers: Record<string, string> = { 'X-Amz-Date': dateString, 'x-amz-security-token': credentials.sessionToken };
    let payloadHash: string;
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
      headers['X-Amz-Content-Sha256'] = payloadHash = await sha256(body);
    } else payloadHash = await sha256('');
    const ignored = new Set(['authorization', 'content-type', 'content-length', 'user-agent', 'presigned-expires', 'expect', 'x-amzn-trace-id']);
    const signable = Object.keys(headers).map(name => name.toLowerCase())
      .filter(name => name.startsWith('x-amz-') || !ignored.has(name)).sort();
    const canonicalHeaders = signable.map(name => {
      const original = Object.keys(headers).find(header => header.toLowerCase() === name)!;
      return `${name}:${headers[original].replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '')}`;
    }).join('\n');
    const canonical = [method, pathname, canonicalQuery(params), canonicalHeaders + '\n', signable.join(';'), payloadHash].join('\n');
    const scope = [dateString.slice(0, 8), service.region, service.name, 'aws4_request'].join('/');
    const stringToSign = ['AWS4-HMAC-SHA256', dateString, scope, await sha256(canonical)].join('\n');
    let key = await hmac(utf8('AWS4' + credentials.secretAccessKey), dateString.slice(0, 8));
    key = await hmac(key, service.region);
    key = await hmac(key, service.name);
    key = await hmac(key, 'aws4_request');
    const signature = [...await hmac(key, stringToSign)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    headers.Authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signable.join(';')}, Signature=${signature}`;
    return headers;
  }
  async function jsonCall(url: string, init?: RequestInit) {
    const response = await fetch(url, { credentials: 'same-origin', redirect: 'error', ...init });
    const text = await response.text();
    if (!response.ok) throw new Error(`网页接口请求失败 (HTTP ${response.status})。`);
    if (text.length > 1_000_000) throw new Error('网页接口响应过大。');
    try { return JSON.parse(text); } catch { throw new Error('网页接口响应格式异常。'); }
  }
  const queryUrl = (params: Record<string, string>) => `${config.origin}${config.gateway}?` +
    Object.keys(params).map(key => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`).join('&');
  function windowValue(path: string[]) {
    let value: any = window;
    for (const field of path) value = value?.[field];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  }
  function userId() {
    const id = windowValue(config.userIdFields);
    if (!/^\d{1,32}$/.test(id)) throw new Error('无法确认登录账号。');
    return id;
  }
  function botId() {
    const id = windowValue(config.botIdFields);
    if (!/^\d{1,32}$/.test(id)) throw new Error('无法确认页面机器人配置。');
    return id;
  }
  function cookieValue(name: string) {
    for (const part of document.cookie.split(';')) {
      const item = part.trim();
      if (item.startsWith(name + '=')) return item.slice(name.length + 1);
    }
    return '';
  }
  function queryValue(field: QueryField) {
    if (field.source === 'window') return windowValue(field.path);
    if (field.source === 'cookie') return cookieValue(field.key);
    if (field.source === 'storage') {
      const raw = window.localStorage?.getItem(field.key);
      if (!raw) return '';
      try {
        const value = JSON.parse(raw)?.[field.field];
        return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
      } catch {
        return '';
      }
    }
    if (field.source === 'timeZone') return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (field.source === 'tabId') return crypto.randomUUID();
    const ua = navigator.userAgent || '';
    if (/Windows/i.test(ua)) return 'windows';
    if (/Mac OS X|Macintosh/i.test(ua)) return 'mac';
    if (/Linux/i.test(ua)) return 'linux';
    return '';
  }
  function completionUrl() {
    const params = new URLSearchParams(config.completionQuery);
    for (const field of config.completionQueryFields) {
      const value = queryValue(field);
      if (!value || value.length > 256) throw new Error(`无法确认页面参数 ${field.name}。`);
      params.set(field.name, value);
    }
    return `${config.completion}?${params.toString()}`;
  }

  async function uploadImages(files: any[]) {
    if (!Array.isArray(files) || files.length !== 5) throw new Error('需要五张图片。');
    const user = userId();
    const prepare = await jsonCall(config.prepare, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(config.prepareBody),
    });
    if ((prepare?.code !== 0 && prepare?.code !== '0') || !prepare?.data) throw new Error('上传准备失败。');
    const serviceId = prepare.data.service_id;
    const auth = prepare.data.upload_auth_token;
    if (typeof serviceId !== 'string' || !/^[\w-]{1,64}$/.test(serviceId) || !auth
      || typeof auth.access_key !== 'string' || !auth.access_key || typeof auth.secret_key !== 'string' || !auth.secret_key
      || typeof auth.session_token !== 'string' || !auth.session_token) throw new Error('上传授权无效。');
    const credentials = { accessKeyId: auth.access_key, secretAccessKey: auth.secret_key, sessionToken: auth.session_token };
    const serverTime = typeof auth.current_time === 'string' ? Date.parse(auth.current_time) : NaN;
    const gap = Number.isFinite(serverTime) && Math.abs(serverTime - Date.now()) > 60000 ? serverTime - Date.now() : 0;
    const now = () => new Date(Date.now() + gap);
    const uris: string[] = [];
    for (const file of files) {
      const bytes = bytesFromBase64(file?.base64);
      if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw new Error('图片大小超出范围。');
      const extension = /\.([a-zA-Z0-9]{1,5})$/.exec(String(file?.name ?? ''))?.[1]?.toLowerCase() || 'jpg';
      const applyParams: Record<string, string> = {
        Action: config.uploadService.applyAction, Version: config.uploadService.version, ServiceId: serviceId,
        FileSize: String(bytes.length), FileExtension: `.${extension}`, NeedFallback: config.uploadService.fallback,
        s: Math.random().toString(36).substring(2),
      };
      const applyHeaders = await signedRequestHeaders('GET', config.gateway, applyParams, null, credentials, now());
      const apply = await jsonCall(queryUrl(applyParams), { headers: applyHeaders });
      if (apply?.ResponseMetadata?.Error) throw new Error('上传地址申请失败。');
      const address = apply?.Result?.UploadAddress;
      const info = address?.StoreInfos?.[0];
      const host = address?.UploadHosts?.[0];
      const sessionKey = address?.SessionKey;
      if (!info || typeof info.StoreUri !== 'string' || !/^[\w./-]{1,512}$/.test(info.StoreUri)
        || typeof info.Auth !== 'string' || !info.Auth || typeof host !== 'string' || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)
        || typeof sessionKey !== 'string' || !sessionKey) throw new Error('上传地址无效。');
      const crc = crc32Hex(bytes);
      const uploadedResponse = await fetch(`https://${host}${config.uploadPrefix}${info.StoreUri}`, {
        method: 'POST', credentials: 'omit', redirect: 'error',
        headers: { Authorization: info.Auth, 'Content-CRC32': crc, 'X-Storage-U': encodeURIComponent(user), 'Content-Type': 'application/octet-stream' },
        body: bytes as BodyInit,
      });
      if (!uploadedResponse.ok) throw new Error(`图片上传失败 (HTTP ${uploadedResponse.status})。`);
      const uploadedText = await uploadedResponse.text();
      if (uploadedText.length > 65536) throw new Error('图片上传响应过大。');
      let uploaded: any;
      try { uploaded = JSON.parse(uploadedText); } catch { throw new Error('图片上传响应异常。'); }
      if (Number(uploaded?.code) !== 2000) throw new Error('图片上传未完成。');
      if (uploaded?.data?.crc32 !== undefined && String(uploaded.data.crc32).toLowerCase() !== crc) throw new Error('图片上传校验失败。');
      const commitParams: Record<string, string> = {
        Action: config.uploadService.commitAction, Version: config.uploadService.version, ServiceId: serviceId,
      };
      const commitBody = JSON.stringify({ SessionKey: sessionKey });
      const commitHeaders = await signedRequestHeaders('POST', config.gateway, commitParams, commitBody, credentials, now());
      const commit = await jsonCall(queryUrl(commitParams), { method: 'POST', headers: commitHeaders, body: commitBody });
      if (commit?.ResponseMetadata?.Error) throw new Error('图片确认失败。');
      const result = commit?.Result?.Results?.[0];
      const plugin = commit?.Result?.PluginResult?.[0];
      if (!result) throw new Error('图片确认结果缺失。');
      if (result.UriStatus !== undefined && Number(result.UriStatus) !== 2000) throw new Error('图片确认未通过。');
      const uri = (plugin && typeof plugin.ImageUri === 'string' && plugin.ImageUri)
        || (typeof result.ImageUri === 'string' && result.ImageUri) || result.Uri;
      if (typeof uri !== 'string' || !/^[\w./-]{1,512}$/.test(uri)) throw new Error('图片资源标识无效。');
      uris.push(uri);
    }
    if (new Set(uris).size !== 5) throw new Error('图片资源重复。');
    return { uris };
  }

  async function requestCompletion(body: any) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求内容无效。');
    if (!body.client_meta || typeof body.client_meta !== 'object' || Array.isArray(body.client_meta))
      throw new Error('请求内容无效。');
    const payload = { ...body, client_meta: { ...body.client_meta, bot_id: botId() } };
    const response = await fetch(completionUrl(), {
      method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(90000),
    });
    const type = response.headers.get('content-type') || '';
    if (!response.body) return { status: response.status, type, text: '', interrupted: true };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '', interrupted = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (text.length > 2_000_000) { interrupted = true; await reader.cancel(); break; }
      }
      text += decoder.decode();
    } catch {
      interrupted = true;
      try { await reader.cancel(); } catch { /* 流已关闭。 */ }
    }
    return { status: response.status, type, text, interrupted };
  }

  async function readConversation(conversationId: string) {
    if (typeof conversationId !== 'string' || !/^\d{1,32}$/.test(conversationId)) throw new Error('会话编号无效。');
    const request = config.conversationRequest;
    const payload = {
      cmd: request.cmd, sequence_id: crypto.randomUUID(), channel: request.channel, version: request.version,
      uplink_body: { [request.uplink]: {
        conversation_id: [conversationId], option: { recent_message_count_per_conv: request.recent }, ext: {},
      } },
    };
    const response = await jsonCall(config.conversation, {
      method: 'POST', headers: { 'content-type': 'application/json; encoding=utf-8' }, body: JSON.stringify(payload),
    });
    if (response?.status_code !== 0) throw new Error(`会话读取失败 (${String(response?.status_code ?? '未知')})。`);
    const data = response?.downlink_body?.[request.downlink];
    const list = Array.isArray(data?.conversation_info_list) ? data.conversation_info_list : [];
    const conversation = list.find((item: any) => String(item?.conversation_id ?? '') === conversationId);
    const raw = Array.isArray(conversation?.messages) ? conversation.messages.slice(-100) : [];
    let total = 0;
    const messages: any[] = [];
    for (const message of raw) {
      if (!message || typeof message !== 'object') continue;
      const blocks = Array.isArray(message.content_blocks_v2) ? message.content_blocks_v2 : [];
      const texts = blocks
        .filter((block: any) => block && block.block_type === config.messageBlock && !block.parent_id)
        .map((block: any) => block.content?.text_block?.text)
        .filter((text: any) => typeof text === 'string');
      if (!texts.length && Array.isArray(message.content_blocks)) {
        for (const block of message.content_blocks) {
          if (block && typeof block.content_obj?.text === 'string') texts.push(block.content_obj.text);
        }
      }
      if (!texts.length && typeof message.content === 'string' && message.content) {
        try {
          const parsed = JSON.parse(message.content);
          if (typeof parsed?.text === 'string' && parsed.text) texts.push(parsed.text);
        } catch {
          // 非文本内容块保持为空。
        }
      }
      const text = texts.join('\n');
      total += text.length;
      if (total > 100_000) throw new Error('会话内容过大。');
      const created = Number(message.create_time ?? 0);
      messages.push({
        id: String(message.message_id ?? ''), role: Number(message.user_type),
        text, created: Number.isFinite(created) ? created : 0,
      });
    }
    return { messages };
  }

  if (action === 'upload') return uploadImages(input?.files);
  if (action === 'request') return requestCompletion(input?.body);
  if (action === 'read') return readConversation(input?.conversationId);
  throw new Error('未允许的网络操作。');
}