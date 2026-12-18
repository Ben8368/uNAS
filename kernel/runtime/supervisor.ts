import { ensureOffscreen } from '../hal/offscreen';
import { registerWorkspaceCommands } from '../ipc/workspace-ipc';
import { acquireLease, registerWatchdog, scheduleWatchdog } from './power';
import { tasks } from './instances';
import { disk, installed, profiles, type Image } from '../loader/image';
import { authorizeLaunch } from '../loader/manager';
import { assertCoreReady, invokeCore } from '../loader/core-client';
import { siteCall } from './sites';
import { downloadSignedFile } from '../security/signed-distribution';
import { releaseSource } from '../security/release-source';
import { appendDiagnostic } from '../hal/diagnostics';

const driverFenceKey = 'signedDriverCatalogFenceV1';
type DriverFence = { sequence: number; digest: string; expires: number; enabled: boolean; revokedDigests: string[] };
let driverFenceWrites = Promise.resolve();

function saveDriverFence(next: any) {
  const digest = /^[a-f0-9]{64}$/;
  if (!Number.isSafeInteger(next?.sequence) || next.sequence < 1 ||
      typeof next.digest !== 'string' || !digest.test(next.digest) ||
      !Number.isSafeInteger(next.expires) || next.expires <= Date.now() || typeof next.enabled !== 'boolean' ||
      !Array.isArray(next.revokedDigests) || next.revokedDigests.length > 256 ||
      next.revokedDigests.some((value: unknown) => typeof value !== 'string' || !digest.test(value))) {
    throw new Error('驱动目录记录无效。');
  }
  const saved = driverFenceWrites.then(async () => {
    const previous = (await chrome.storage.local.get(driverFenceKey))[driverFenceKey] as DriverFence | undefined;
    if (previous && (previous.sequence > next.sequence || previous.sequence === next.sequence && previous.digest !== next.digest ||
        previous.revokedDigests.some((value: string) => !next.revokedDigests.includes(value)))) {
      throw new Error('签名驱动目录已回退、序号冲突或撤销记录被移除。');
    }
    if (previous?.sequence !== next.sequence) {
      const { sequence, digest, expires, enabled, revokedDigests } = next;
      await chrome.storage.local.set({ [driverFenceKey]: { sequence, digest, expires, enabled, revokedDigests } });
    }
  });
  driverFenceWrites = saved.catch(() => {});
  return saved;
}

const jobs = new Map<
  string,
  { digest: string; run: string; release: ReturnType<typeof acquireLease>; timer: ReturnType<typeof setTimeout> }
>();
function finish(id: string) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  clearTimeout(job.timer);
  job.release();
  tasks.get(id)?.finish('completed');
}
function track(image: Image, id: string, run: string, active: boolean) {
  if (!image.system.modules.some((m) => m.service && m.id === id) || typeof run !== 'string' || run.length !== 36)
    throw new Error('任务实例无效。');
  let job = jobs.get(id);
  if (!active) {
    if (job?.run === run) finish(id);
    return;
  }
  if (job?.run !== run) {
    finish(id);
    const release = acquireLease(id, 240000);
    tasks.start(id);
    job = { digest: image.meta.sha256, run, release, timer: undefined };
    jobs.set(id, job);
  }
  job.release.progress();
  clearTimeout(job.timer);
  job.timer = setTimeout(() => finish(id), 240000);
}

const alarms = new Set<string>();
async function current(digest?: string) {
  const image = await installed(await disk.load());
  if (digest && digest !== image.meta.sha256) throw new Error('系统版本已变化，请重新打开工作台。');
  for (const [id, job] of jobs) if (job.digest !== image.meta.sha256) finish(id);
  profiles(image);
  for (const { service, id } of image.system.modules) {
    if (service && !alarms.has(id + '-resume')) {
      alarms.add(id + '-resume');
      registerWatchdog(id + '-resume');
    }
  }
  return image;
}

async function dispatch(image: Image, method?: string, params?: unknown) {
  await ensureOffscreen();
  const response = await chrome.runtime.sendMessage({
    target: 'services',
    channel: image.channel,
    digest: image.meta.sha256,
    method,
    params,
  });
  if (!response?.ok) throw new Error(response?.error || '后台服务不可用。');
  return response.value;
}
registerWorkspaceCommands('kernel', new Set(['dispatch']), async (args: any) => {
  const image = await current(args.digest);
  if (!args.service) return dispatch(image);
  if (
    !image.system.modules.some((m) => m.service && m.id === args.service) ||
    !/^[a-z][a-z0-9-]{0,39}$/.test(args.command?.type)
  )
    throw new Error('未注册的服务。');
  return dispatch(image, args.service + '.' + args.command.type, args.command);
});

async function recover(alarm?: string) {
  if (!(await disk.load()).active) return;
  const image = await current();
  if (!alarm || image.system.modules.some((m) => m.service && alarm === m.id + '-resume'))
    await dispatch(image, alarm);
}
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name.endsWith('-resume')) void recover(name).catch(console.warn);
});
chrome.runtime.onStartup.addListener(() => void recover().catch(console.warn));
chrome.runtime.onInstalled.addListener(() => void recover().catch(console.warn));

async function syscall({ digest, method, args }: any) {
  const image = await current(digest);
  const [a, b] = args;
  switch (method) {
    case 'task.track':
      return track(image, a, b, args[2] === true);
    case 'schedule':
      if (image.system.modules.some((m) => m.service && a === m.id + '-resume') && typeof b === 'boolean')
        return scheduleWatchdog(a, b);
      break;
    case 'legacy.get':
      if (a === 'locationChecker_v1') return chrome.storage.local.get(a);
      break;
    case 'drivers.catalog':
      return downloadSignedFile(releaseSource.index('registry/drivers.json'), 24 * 1024, true, '签名驱动目录暂不可用。');
    case 'drivers.asset':
      if (typeof a === 'string' && /^driver-[a-z0-9-]{1,40}-v\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(a) &&
          (b === undefined || typeof b === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b))) {
        return downloadSignedFile(releaseSource.asset(b ?? a, b ? `${a}.json` : 'driver.json'), 8192, false,
          '签名驱动下载失败或来源无效。');
      }
      break;
    case 'drivers.fence.get':
      return (await chrome.storage.local.get(driverFenceKey))[driverFenceKey];
    case 'drivers.fence.save':
      return saveDriverFence(a);
    case 'system.core':
      return assertCoreReady(a);
    case 'system.wasm':
      return invokeCore(a, b);
    case 'diagnostics.write':
      return appendDiagnostic(a, image.system.modules.map(module => module.id));
    case 'packages.authorize':
      return authorizeLaunch(a, b);
    default:
      return siteCall(image, method, args);
  }
  throw new Error('后台调用未授权。');
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL('offscreen.html') ||
    message?.target !== 'syscall'
  )
    return false;
  syscall(message).then(
    (value) => respond({ ok: true, value }),
    (error) => respond({ error: error.message, code: error.code }),
  );
  return true;
});
