import { assertCoreReady } from '../loader/core-client';
import { imageBytes, siteAccess } from './site-access';
import { openSearchPage, readSearchResponse, stopSearchResponse, executeTopFrame, executeImageAction } from '../hal/browser';
import { interact } from '../hal/document';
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
  if (
    method === 'page.action' &&
    a.documentIds?.length === 1 &&
    ['read', 'paste', 'uploads', 'request'].includes(b)
  ) {
    if (b !== 'read') {
      if (!owned.has(tabId) || active || pinned || !c.core?.wasmHash)
        throw new Error('任务标签页的所有权已变化。');
      await assertCoreReady(c.core);
      const vision = b === 'uploads' || b === 'request';
      const capability = b === 'paste' ? 'images.paste.v1' : vision ? 'ai.vision.v1' : undefined;
      const currentOrigins = await authorizedOrigins(capability);
      if (capability && !currentOrigins.includes(origin + '/*')) throw new Error('驱动未授权此站点。');
      await allowed(url, currentOrigins);
      if (b === 'paste') {
        const files = c.files;
        if (c.url !== url || !Array.isArray(files) || files.length < 1 || files.length > 10 ||
            files.length !== c.required || new Set(files.map(file => file?.name)).size !== files.length ||
            files.some(file => typeof file?.name !== 'string' || !/^[\w.-]{1,128}\.(?:png|jpe?g|webp|avif)$/i.test(file.name) ||
              !/^image\/(jpeg|png|webp|avif)$/.test(file.type) || typeof file.base64 !== 'string' ||
              !file.base64.length || file.base64.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.base64)))
          throw new Error('待粘贴的图片无效。');
      }
      const tab = await chrome.tabs.get(tabId);
      if (!owned.has(tabId) || tab.active || tab.pinned || tab.url !== url || (tab.pendingUrl && tab.pendingUrl !== url)) throw new Error('任务标签页已变化。');
    }
    const target = { tabId, documentIds: [a.documentIds[0]] };
    if (b === 'uploads' || b === 'request') {
      if (c.url !== url) throw new Error('任务标签页已变化。');
      const { form, names, body, token } = c;
      return executeImageAction(target, b, { url, form, names, body, token });
    }
    return executeTopFrame(target, 'ISOLATED', interact, [origin, b, c]);
  }
  throw new Error('未允许的页面操作。');
}
