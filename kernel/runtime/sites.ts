import { assertCoreReady } from '../loader/core-client';
import { imageBytes, siteAccess } from './site-access';
import { openSearchPage, readSearchResponse, stopSearchResponse, executeTopFrame, executeVisionAction } from '../hal/browser';
import type { Image } from '../loader/image';
import { imageNetworkRequest } from '../hal/image-network';
import { installedApps } from '../loader/manager';

const searches = new Map<number, { key: string; addresses: Set<string>; endpoint: string; unregister: () => Promise<void> }>();
function releaseSearch(id: number, removed = false) {
  const search = searches.get(id);
  searches.delete(id);
  if (!search) return;
  const unregistering = search.unregister();
  if (!removed) void unregistering.then(() => stopSearchResponse(id, search.key)).catch(() => {});
}
const owned = new Set<number>();
function event(name: string, ...params: unknown[]) {
  void chrome.runtime.sendMessage({ target: 'event', event: name, params }).catch(() => {});
}
chrome.tabs.onActivated.addListener(({ tabId }) => {
  releaseSearch(tabId);
  if (owned.delete(tabId)) event('tabs.activated', { tabId });
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (!owned.has(id)) return;
  const search = searches.get(id);
  if (change.url && search && !search.addresses.has(change.url.split('#')[0])) releaseSearch(id);
  if (change.status === 'complete') void search?.unregister();
  if (change.pinned) {
    releaseSearch(id);
    owned.delete(id);
  }
  event('tabs.updated', id, { url: change.url, pinned: change.pinned, status: change.status });
});
chrome.tabs.onRemoved.addListener((id) => {
  releaseSearch(id, true);
  owned.delete(id);
});

// 只转发驱动声明的固定接口配置；配置字段和页面来源均由内核重新校验。
function visionConfig(value: any, origin: string) {
  const text = (v: unknown, max: number, pattern: RegExp) => {
    if (typeof v !== 'string' || !v || v.length > max || !pattern.test(v)) throw new Error('网页接口配置无效。');
    return v;
  };
  const path = (v: unknown) => text(v, 200, /^\/[\w/.-]+$/);
  const key = (v: unknown) => text(v, 64, /^[a-zA-Z0-9_]+$/);
  const token = (v: unknown) => text(v, 64, /^[A-Za-z0-9_.-]+$/);
  const pagePath = text(value?.pagePath, 200, /^[\w^$\\[\]()?+.*:/-]+$/);
  try { new RegExp(pagePath); } catch { throw new Error('网页接口配置无效。'); }
  const body = value?.prepareBody;
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length || Object.keys(body).length > 10)
    throw new Error('网页接口配置无效。');
  const prepareBody: Record<string, string | number | boolean> = {};
  for (const [name, item] of Object.entries(body)) {
    if (!/^[a-zA-Z0-9_]{1,40}$/.test(name)
      || !(typeof item === 'string' && item.length <= 64 || typeof item === 'number' && Number.isFinite(item) || typeof item === 'boolean'))
      throw new Error('网页接口配置无效。');
    prepareBody[name] = item as any;
  }
  const service = value?.uploadService;
  const request = value?.conversationRequest;
  const fields = value?.userIdFields;
  const queryFields = value?.completionQueryFields;
  const botFields = value?.botIdFields;
  if (!service || typeof service !== 'object' || !Array.isArray(fields) || !fields.length || fields.length > 8
    || !fields.every(key) || !request || typeof request !== 'object'
    || !Number.isInteger(request.cmd) || request.cmd < 1 || request.cmd > 1_000_000
    || !Number.isInteger(request.channel) || request.channel < 1 || request.channel > 100
    || !Number.isInteger(request.recent) || request.recent < 1 || request.recent > 100
    || !Number.isInteger(value.messageBlock) || value.messageBlock < 1 || value.messageBlock > 1_000_000
    || !Array.isArray(queryFields) || !queryFields.length || queryFields.length > 20
    || !Array.isArray(botFields) || !botFields.length || botFields.length > 8 || !botFields.every(key))
    throw new Error('网页接口配置无效。');
  const queryNames = new Set<string>();
  const normalizedQueryFields = queryFields.map((item: any) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !key(item.name) || queryNames.has(item.name))
      throw new Error('网页接口配置无效。');
    queryNames.add(item.name);
    if (item.source === 'window' && Array.isArray(item.path) && item.path.length > 0 && item.path.length <= 8 && item.path.every(key)) {
      return { name: item.name, source: 'window', path: [...item.path] };
    }
    if (item.source === 'cookie' && token(item.key)) return { name: item.name, source: 'cookie', key: item.key };
    if (item.source === 'storage' && token(item.key) && key(item.field)) {
      return { name: item.name, source: 'storage', key: item.key, field: item.field };
    }
    if (item.source === 'timeZone' || item.source === 'tabId' || item.source === 'os') {
      return { name: item.name, source: item.source };
    }
    throw new Error('网页接口配置无效。');
  });
  return {
    origin, pagePath,
    prepare: path(value.prepare), completion: path(value.completion), conversation: path(value.conversation),
    gateway: path(value.gateway), uploadPrefix: path(value.uploadPrefix),
    completionQuery: text(value.completionQuery, 500, /^[A-Za-z0-9_=&.%+-]*$/),
    completionQueryFields: normalizedQueryFields,
    prepareBody,
    uploadService: {
      name: token(service.name), region: token(service.region), version: token(service.version),
      applyAction: token(service.applyAction), commitAction: token(service.commitAction), fallback: token(service.fallback),
    },
    userIdFields: [...fields],
    botIdFields: [...botFields],
    conversationRequest: {
      cmd: request.cmd, channel: request.channel, version: token(request.version),
      uplink: key(request.uplink), downlink: key(request.downlink), recent: request.recent,
    },
    messageBlock: value.messageBlock,
  };
}

export async function siteCall(image: Image, method: string, args: any[]) {
  const [a, b, c] = args;
  const { origins, allowed, authorizedOrigins } = await siteAccess(image);
  if (method === 'image-network.request') {
    const current = await authorizedOrigins('images.generate.v1');
    const driver = image.system.modules.find(module => module.id === a && module.provides?.includes('images.generate.v1'));
    const state = await installedApps();
    const installed = state.apps.find(app => app.entry.id === a);
    const selected = image.system.modules.some(module => module.service
      && (module.dependencies?.includes(a) || module.optionalRequires?.includes('images.generate.v1'))
      && state.apps.some(app => app.entry.id === module.id && app.enabled && !state.revoked.includes(app.entry.manifestSha256)));
    if (!selected || !driver?.network || !installed?.enabled || state.revoked.includes(installed.entry.manifestSha256)
      || !b?.core?.wasmHash) throw new Error('生图驱动未授权。');
    await assertCoreReady(b.core);
    const page = await allowed(driver.network.page, current);
    if (!driver.origins?.includes(page.origin + '/*')) throw new Error('生图驱动站点未授权。');
    return imageNetworkRequest(driver.network, b.operation, b.payload, b.account);
  }
  if (method === 'vision.upload' || method === 'vision.request' || method === 'vision.read') {
    const tabId = typeof a?.tabId === 'number' ? a.tabId : 0;
    if (!Number.isInteger(tabId) || tabId <= 0 || !Array.isArray(a?.documentIds) || a.documentIds.length !== 1
      || typeof a.documentIds[0] !== 'string' || !b?.core?.wasmHash) throw new Error('任务标签页授权无效。');
    if (!owned.has(tabId)) throw new Error('任务标签页的所有权已变化。');
    await assertCoreReady(b.core);
    const current = await authorizedOrigins('ai.vision.v1');
    const { active, pinned, url, pendingUrl } = await chrome.tabs.get(tabId);
    const page = await allowed(url, current);
    if (!current.includes(page.origin + '/*') || active || pinned
      || !owned.has(tabId) || (pendingUrl && pendingUrl !== url)) throw new Error('任务页面已变化。');
    const config = visionConfig(b.network, page.origin);
    if (!new RegExp(config.pagePath).test(page.pathname)) throw new Error('任务页面已变化。');
    let payload: any;
    if (method === 'vision.upload') {
      const files = b.files;
      if (!Array.isArray(files) || files.length !== 5) throw new Error('需要五张图片。');
      const names = new Set<string>();
      for (const file of files) {
        if (!file || typeof file.name !== 'string' || !/^image_\d+\.(jpg|png|webp)$/.test(file.name) || names.has(file.name)
          || typeof file.type !== 'string' || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
          || typeof file.base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.base64) || file.base64.length > 4_000_000)
          throw new Error('图片数据无效。');
        names.add(file.name);
      }
      payload = { files: files.map(({ name, type, base64 }: any) => ({ name, type, base64 })) };
    } else if (method === 'vision.request') {
      if (typeof b.token !== 'string' || !/^LC[A-Za-z0-9]{20}$/.test(b.token)
        || !b.body || typeof b.body !== 'object') throw new Error('请求内容无效。');
      const body = JSON.stringify(b.body);
      if (body.length > 200_000 || !body.includes(b.token)) throw new Error('请求内容无效。');
      payload = { body: b.body };
    } else {
      if (typeof b.conversationId !== 'string' || !/^\d{1,32}$/.test(b.conversationId)) throw new Error('会话编号无效。');
      payload = { conversationId: b.conversationId };
    }
    const execution = await executeVisionAction(
      { tabId, documentIds: [a.documentIds[0]] }, method.slice('vision.'.length) as 'upload' | 'request' | 'read', { config, ...payload },
    );
    return execution.result;
  }
  if (method === 'sites.has')
    return (
      Array.isArray(a) &&
      a.length &&
      a.every((o) => origins.includes(o)) &&
      chrome.permissions.contains({ origins: a })
    );
  if (method === 'search.open') {
    if (!c?.wasmHash) throw new Error('缺少任务授权。');
    await assertCoreReady(c);
    const current = await authorizedOrigins('images.search.v1');
    const page = await allowed(a, current);
    const endpoint = await allowed(b, current);
    if (!current.includes(page.origin + '/*') || !page.searchParams.get('keyword') || page.hash ||
        !/^\/[\w/-]+$/.test(page.pathname) || endpoint.search || endpoint.hash)
      throw new Error('搜索地址无效。');
    const variants = args[3] ?? [page.href];
    if (!Array.isArray(variants) || variants.length > 8) throw new Error('搜索地址无效。');
    const addresses = new Set([page.href]);
    for (const raw of variants) {
      const variant = new URL(raw);
      if (variant.origin !== page.origin || variant.username || variant.password || variant.hash ||
          variant.pathname.replace(/\/$/, '') !== page.pathname.replace(/\/$/, '') ||
          variant.searchParams.getAll('keyword').length !== 1 ||
          variant.searchParams.get('keyword') !== page.searchParams.get('keyword'))
        throw new Error('搜索地址与任务不符。');
      addresses.add(variant.href);
    }
    const { id, active, key, unregister } = await openSearchPage(page.href, endpoint.href);
    owned.add(id);
    const search = { key, addresses, endpoint: endpoint.href, unregister };
    searches.set(id, search);
    try {
      const tab = await chrome.tabs.get(id);
      if (active || tab.active || tab.pinned || searches.get(id) !== search) throw new Error('搜索页已被接管。');
      if (tab.status === 'complete') void unregister();
    } catch (error) {
      owned.delete(id);
      releaseSearch(id);
      throw error;
    }
    return { id };
  }
  if (method === 'tabs.open') {
    const { id, active } = await chrome.tabs.create({ url: (await allowed(a)).href, active: false });
    if (!active) owned.add(id);
    return { id, active };
  }
  if (method === 'page.image') return imageBytes(await allowed(a));
  const tabId = typeof a === 'number' ? a : a?.tabId;
  if (!Number.isInteger(tabId) || tabId <= 0) throw new Error('无效的标签页。');
  const { active, pinned, url, pendingUrl, status } = await chrome.tabs.get(tabId);
  if (!url && pendingUrl && method === 'tabs.get') return { status: 'loading' };
  const { origin } = await allowed(url);
  if (method === 'tabs.get') return { active, pinned, url, pendingUrl, status };
  if (pendingUrl && pendingUrl !== url) throw new Error('网页正在跳转。');
  if (method === 'tabs.close' && !active && !pinned && owned.has(tabId)) {
    await chrome.tabs.remove(tabId);
    owned.delete(tabId);
    return;
  }
  if (method === 'search.read') {
    const job = searches.get(tabId);
    const current = await authorizedOrigins('images.search.v1');
    const page = await allowed(url, current);
    page.hash = '';
    if (!job || !owned.has(tabId) || active || pinned || !job.addresses.has(page.href) || typeof b !== 'string' || !b)
      throw new Error('搜索任务页面已变化。');
    await allowed(job.endpoint, current);
    if (!owned.has(tabId) || searches.get(tabId) !== job) throw new Error('搜索页已被接管。');
    void job.unregister();
    const response = await readSearchResponse(tabId, b, job.key, [...job.addresses]);
    if (!owned.has(tabId) || searches.get(tabId) !== job) throw new Error('搜索页已被接管。');
    if (response) searches.delete(tabId);
    return response;
  }
  if (method === 'page.bind') return executeTopFrame({ tabId }, 'ISOLATED', () => location.href, []);
  throw new Error('未允许的页面操作。');
}