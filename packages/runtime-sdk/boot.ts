import { bindings } from '@product/bindings';

// 只有系统沙箱获得此端口。独立应用使用各自的 SDK 和 Worker。
const { port, version, labels } = (globalThis as any).webKernel;
let serial = 0;
const calls = new Map<number, (reply: any) => void>();
const commands = new Map<string, (args: any) => Promise<unknown>>();
const listeners = new Map<string, Set<Function>>();
let directory: any;
export class PlatformError extends Error {
  constructor(
    public code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function call(method: string, ...args: any[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => {
      calls.delete(id);
      reject(new Error('系统调用超时，请核对当前状态。'));
    }, 120000);
    calls.set(id, (reply) => {
      clearTimeout(timeout);
      if (reply.error) reject(new PlatformError(reply.code, reply.error));
      else resolve(reply.value);
    });
    port.postMessage({ id, method, args });
  });
}
port.onmessage = async ({ data }) => {
  if (data.event) {
    if (data.event === 'apps') directory = data.value;
    listeners.get(data.event)?.forEach((fn) => fn(...(data.params ?? [data.value])));
  } else if (data.request) {
    const { request, method, params } = data;
    try {
      const run = commands.get(method);
      if (!run) throw new Error('未注册的后台命令。');
      port.postMessage({ request, value: await run(params) });
    } catch (error) {
      port.postMessage({ request, error: error.message });
    }
  } else {
    calls.get(data.id)?.(data);
    calls.delete(data.id);
  }
};

function events(name: string) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  const set = listeners.get(name);
  return {
    addListener(fn: Function) {
      set.add(fn);
    },
    removeListener(fn: Function) {
      set.delete(fn);
    },
  };
}
export function subscribeWorkspaceEvents(name: string, fn: Function) {
  const event = events(name);
  event.addListener(fn);
  return () => event.removeListener(fn);
}
export const invoke = (method: string, params: any = {}) =>
  method.startsWith('kernel.')
    ? call('system.' + method.slice(7), params.value)
    : call('service.command', method.split('.')[0], params);
export const getBuildMetadata = async () => ({ version });
export const browserSystem = {
  readCpu: () => call('system.cpu'),
  readMemory: () => call('system.memory'),
  platform: () => call('system.platform'),
};
export const browserPermissions = {
  requestOrigins: (list: string[]) => call('sites.request', list),
  hasOrigins: (list: string[]) => call('sites.has', list),
};
export const browserTabs = {
  activated: events('tabs.activated'),
  updated: events('tabs.updated'),
  open: (options: any) => call('tabs.open', options.url),
  close: (id: number) => call('tabs.close', id),
  get: (id: number) => call('tabs.get', id),
};
export const localStorageArea = { get: (key: string) => call('legacy.get', key) };
export const driverDistribution = {
  catalog: (): Promise<string> => call('drivers.catalog'),
  asset: (tag: string, date?: string): Promise<string> =>
    date === undefined ? call('drivers.asset', tag) : call('drivers.asset', tag, date),
  readFence: () => call('drivers.fence.get'),
  saveFence: (fence: unknown): Promise<void> => call('drivers.fence.save', fence),
};
let pinned: unknown;
export async function assertCoreReady(core?: unknown) {
  return (pinned = await call('system.core', core));
}
export const invokeCore = (core: unknown, request: unknown) => call('system.wasm', core, request);
export const writeDiagnostic = (entry: unknown) => call('diagnostics.write', entry);
export const listActiveDownloads = () => call('downloads.list');
export const startBrowserDownload = (url: string) => call('downloads.start', url);
export const cancelBrowserDownload = (id: number) => call('downloads.cancel', id);
export function compareVersions(a: string, b: string) {
  const parts = b.split('.').map(Number);
  return a
    .split('.')
    .map(Number)
    .reduce((v, n, i) => v || n - parts[i], 0);
}
export const capabilityLabels = Object.assign(
  {},
  labels,
  ...bindings.map((rule) => ('labels' in rule ? rule.labels : {})),
);
let issues = {};
export const appDirectory = {
  observe(fn: Function) {
    if (directory) fn(directory);
    return subscribeWorkspaceEvents('apps', fn);
  },
  incompatibility: (entry: any) => issues[entry.id],
};
export async function refreshCatalog() {
  const result = await call('packages.refresh');
  issues = result.issues;
  return result.catalog;
}
function validate(artifact: any) {
  const profile = bindings.find((rule) => rule.id === artifact.entry.id);
  return profile && 'validate' in profile ? profile.validate?.(artifact.source, artifact.entry.id) : undefined;
}
export async function prepareApp(entry: any) {
  const candidate = await call('packages.prepare', entry);
  validate(candidate.artifact);
  return candidate;
}
export const installApp = (candidate: any, grants: any) => call('packages.install', candidate, grants);
export const setAppState = (id: string, state: string) => call('packages.state', id, state);
export async function authorizeLaunch(id: string, pinned?: any) {
  const result = await call('packages.authorize', id, pinned);
  const value = validate(result.app);
  if (result.executable.runtime === 'workflow') result.executable.definition = value;
  if (result.executable.runtime === 'site-adapter') result.executable.adapter = value;
  return result;
}
export async function runSandboxApp({ app, input }: any, signal: AbortSignal) {
  signal.throwIfAborted();
  const run = crypto.randomUUID();
  const stop = () => void call('packages.stop', run);
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await call('packages.run', run, app.entry.id, { digest: app.entry.manifestSha256, input });
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

const instances = new Map<string, any>();
export const windows = {
  start(appId: string) {
    const instance = {
      appId,
      instanceId: crypto.randomUUID(),
      kind: 'window',
      state: 'running',
      stop: () => instances.delete(appId),
      suspend: () => (instance.state = 'suspended'),
      resume: () => (instance.state = 'running'),
    };
    instances.set(appId, instance);
    return instance;
  },
  get: (id: string) => instances.get(id),
};
export const instanceSnapshot = () =>
  Array.from(instances.values(), ({ appId, instanceId, kind, state }) => ({ appId, instanceId, kind, state }));

export function registerTaskWakeup(name: string, create: Function) {
  const kick = create((active: boolean) => call('schedule', name, active));
  commands.set(name, async () => {
    void kick();
  });
}
export function registerWorkspaceCommands(id: string, methods: Set<string>, execute: Function) {
  for (const type of methods) commands.set(id + '.' + type, async (params) => execute({ ...params, type }));
}
export const registerWorkspaceEvents = (id: string) => () => port.postMessage({ changed: id });
export function openTaskStore<T>(key: string, migrate: () => Promise<T>) {
  const save = (state: T) => call('store.save', key, state);
  return {
    save,
    async load() {
      const state = await call('store.load', key);
      if (state !== undefined && state !== null) return state;
      const initial = await migrate();
      await save(initial);
      return initial;
    },
  };
}

export function createTaskRuntime<T>(store: any, process: (signal: AbortSignal, progress: () => void) => Promise<void>, onError: (error: unknown) => void, id: string) {
  let lane = Promise.resolve<any>(undefined),
    worker: AbortController,
    running: Promise<void>,
    resume = false;
  function serialize(operation: Function) {
    const next = lane.then(() => operation());
    lane = next.catch(() => {});
    return next;
  }
  function kick() {
    if (worker) return running;
    worker = new AbortController();
    const run = crypto.randomUUID();
    const track = (active: boolean) => call('task.track', id, run, active);
    running = track(true)
      .then(() => {
        worker.signal.throwIfAborted();
        return process(worker.signal, () => {
          void track(true).catch(onError);
        });
      })
      .catch((error) => {
        if (!worker.signal.aborted) onError(error);
      })
      .finally(() => {
        void track(false).catch(onError);
        worker = undefined;
        if (resume) {
          resume = false;
          void kick();
        }
      });
    return running;
  }
  return {
    serialize,
    kick,
    update: (op: Function) =>
      serialize(async () => {
        const state = await store.load();
        const result = await op(state);
        await store.save(state);
        return result;
      }),
    pause(reason: Error) {
      resume = false;
      worker?.abort(reason);
    },
    resume() {
      if (worker) resume = true;
      else void kick();
    },
  };
}

// 仅传递结构化数据。页面函数在系统包内转换成受限的读写操作。
export function executeTopFrame(target: any, _world: string, func: any, args: any[]) {
  if (!target.documentIds) return call('page.bind', target);
  if (!func.operation) throw new Error('未声明的页面操作。');
  return func.operation(
    (op: string, input: any) =>
      op === 'read-url' ? call('page.bind', target) : Promise.reject(new Error('页面操作已禁用。')),
    ...args,
  );
}
export const imageBytes = (url: string) => call('page.image', url);
export const openSearchPage = (url: string, endpoint: string, addresses: string[]) =>
  call('search.open', url, endpoint, pinned, addresses);
export const readSearchResponse = (tabId: number, documentId: string) => call('search.read', tabId, documentId);
export const openSearchSource = (url: string, download: boolean) => call('search.source', url, download);

export const requestImageNetwork = (driver: string, operation: string, payload: unknown, account?: string) =>
  call('image-network.request', driver, { operation, payload, account, core: pinned });
export const uploadVisionImages = (target: any, files: unknown[], network: unknown) =>
  call('vision.upload', target, { files, network, core: pinned });
export const requestVisionCompletion = (target: any, body: unknown, token: string, network: unknown) =>
  call('vision.request', target, { body, token, network, core: pinned });
export const readVisionConversation = (target: any, conversationId: string, network: unknown) =>
  call('vision.read', target, { conversationId, network, core: pinned });
