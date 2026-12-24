import { visionNetwork } from './vision-network';
export { capabilityMatrix } from './matrix';
export type StorageChange = chrome.storage.StorageChange;
export type CpuInfo = chrome.system.cpu.CpuInfo;
export const localStorageArea = {
  get: (key: string) => chrome.storage.local.get(key),
  set: (data: Record<string, unknown>) => chrome.storage.local.set(data),
  get changes() { return chrome.storage.onChanged; },
};

export const browserTabs = {
  get activated() { return chrome.tabs.onActivated; },
  get updated() { return chrome.tabs.onUpdated; },
  update: (id: number, options: chrome.tabs.UpdateProperties) => chrome.tabs.update(id, options),
  open: (options: chrome.tabs.CreateProperties) => chrome.tabs.create(options),
  get: (id: number) => chrome.tabs.get(id),
  close: (id: number) => chrome.tabs.remove(id),
};

export async function openSearchPage(url: string, endpoint: string) {
  const page = new URL(url);
  const key = crypto.randomUUID();
  const id = 'search-' + key;
  page.hash = new URLSearchParams({ 'unas-search': key, endpoint }).toString();
  await chrome.scripting.registerContentScripts([{
    id, matches: [page.origin + page.pathname.replace(/\/$/, '') + '*'], js: ['search-response.js'],
    runAt: 'document_start', world: 'MAIN', persistAcrossSessions: false,
  }]);
  let unregistering: Promise<void> | undefined;
  const unregister = () => unregistering ??= chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => {});
  try {
    const tab = await browserTabs.open({ url: page.href, active: false });
    setTimeout(unregister, 45000);
    return { id: tab.id, active: tab.active, key, unregister };
  } catch (error) {
    unregister();
    throw error;
  }
}

export function stopSearchResponse(tabId: number, key: string) {
  return executeTopFrame({ tabId }, 'MAIN', (key) => {
    window[Symbol.for(key)]?.cancel();
    return true;
  }, [key]);
}

export async function readSearchResponse(tabId: number, documentId: string, key: string, addresses: string[]) {
  const { result } = await executeTopFrame({ tabId, documentIds: [documentId] }, 'MAIN', (key: string, addresses: string[]) => {
    const slot = Symbol.for(key);
    const data = window[slot];
    const url = new URL(location.href);
    url.hash = '';
    if (!addresses.includes(url.href)) {
      data?.cancel();
      return { status: 0, text: '' };
    }
    if (!data?.ready) return null;
    const { status, text } = data;
    data.cancel();
    if (!Number.isInteger(status) || typeof text !== 'string' || text.length > 2 * 1024 * 1024)
      return { status: 0, text: '' };
    return { status, text };
  }, [key, addresses]);
  return result;
}

export function executeVisionAction(
  target: Pick<chrome.scripting.InjectionTarget, 'tabId' | 'documentIds'>,
  action: 'upload' | 'request' | 'read',
  input: unknown,
) {
  return executeTopFrame(target, 'MAIN', visionNetwork, [action, input]);
}

export const browserPermissions = {
  has: (permission: chrome.runtime.ManifestPermission) => chrome.permissions.contains({ permissions: [permission] }),
  hasOrigins: (origins: string[]) => chrome.permissions.contains({ origins }),
  requestOrigins: (origins: string[]) => chrome.permissions.request({ origins }),
};

export async function executeTopFrame<Args extends unknown[], T>(
  target: Pick<chrome.scripting.InjectionTarget, 'tabId' | 'documentIds'>,
  world: `${chrome.scripting.ExecutionWorld}`,
  func: (...args: Args) => T,
  args: Args,
) {
  const [execution] = await chrome.scripting.executeScript({ target, world, func, args });
  if (execution?.result === undefined || execution.frameId !== 0) throw new Error('网页未返回数据，请检查任务标签页。');
  return execution;
}

export const browserSystem = {
  platform: () => chrome.runtime.getPlatformInfo(),
  idle: () => chrome.idle.queryState(60),
  async displayCount() { return (await chrome.system.display.getInfo()).length; },
  async readCpu() { return chrome.system?.cpu?.getInfo(); },
  async readMemory() { return chrome.system?.memory?.getInfo(); },
};

export function browserFeatures(api: typeof chrome = chrome) {
  return {
    tabs: typeof api.tabs?.get === 'function' && typeof api.tabs?.create === 'function',
    scripting: typeof api.scripting?.executeScript === 'function',
    hostPermissions: typeof api.permissions?.contains === 'function',
    platform: typeof api.runtime?.getPlatformInfo === 'function',
    idle: typeof api.idle?.queryState === 'function',
    display: typeof api.system?.display?.getInfo === 'function',
    downloads: typeof api.downloads?.search === 'function',
    cpu: typeof api.system?.cpu?.getInfo === 'function',
    memory: typeof api.system?.memory?.getInfo === 'function',
  };
}
