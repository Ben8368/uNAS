import { setProfiles } from './runtimes';
import { releaseSource } from '../security/release-source';
import { sha256, verifySignedDocument } from '../security/signed-distribution';
import { readLimited } from './core-client';
import { openTaskStore } from '../storage/task-storage';

declare const __SYSTEM_PUBLIC_KEY_B64__: string;
export type Module = {
  id: string;
  runtime: string;
  entry?: string;
  hostApiVersion?: number;
  capabilities?: string[];
  service?: boolean;
  origins?: string[];
  network?: { page: string; modulePattern: string; clientExport: string; clientBasePath: string; routes: Record<string, string> };
  provides?: string[];
  dependencies?: string[];
  optionalRequires?: string[];
};

function validImageNetwork(network: NonNullable<Module['network']>, origins?: string[]) {
  try {
    const page = new URL(network.page);
    return page.protocol === 'https:' && !page.username && !page.password && !page.port && !page.hash
      && origins?.includes(page.origin + '/*') && typeof network.modulePattern === 'string'
      && network.modulePattern.startsWith('^/') && network.modulePattern.endsWith('$')
      && network.modulePattern.length <= 120 && !/[()|{}]/.test(network.modulePattern)
      && (new RegExp(network.modulePattern), true)
      && /^[a-zA-Z_$][\w$]{0,40}$/.test(network.clientExport)
      && /^\/[a-zA-Z0-9_/-]{0,80}$/.test(network.clientBasePath) && !network.clientBasePath.endsWith('/')
      && Object.keys(network.routes).length === (Object.hasOwn(network.routes, 'profile') ? 6 : 5)
      && ['upload-init', 'upload-chunk', 'upload-complete', 'submit', 'status',
        ...(Object.hasOwn(network.routes, 'profile') ? ['profile'] : [])].every(key =>
        /^\/[a-zA-Z0-9_/-]{1,200}$/.test(network.routes[key]) && !network.routes[key].includes('//')
          && network.routes[key].startsWith(network.clientBasePath + '/'));
  } catch { return false; }
}
export type System = { desktop: string; services: string; theme: string; modules: Module[] };
type Manifest = {
  version: string;
  sequence: number;
  issued: number;
  expires: number;
  sha256: string;
  revoked: string[];
  kernelApi: number;
  releaseTag?: string;
};
export type Slot = 'A' | 'B';
export type Disk = {
  active?: Slot;
  pending?: Slot;
  slots: Partial<Record<Slot, string>>;
  fence?: string;
  failed?: string;
};
export const disk = openTaskStore<Disk>('webkernel-boot-v1', async () => ({ slots: {} }));
export const limit = 16 * 1024 * 1024;
const hash = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const encoder = new TextEncoder();

export async function manifest(channel: string, historical = false): Promise<Manifest> {
  if (!__SYSTEM_PUBLIC_KEY_B64__) throw new Error('此内核未配置系统签名公钥。');
  if (typeof channel !== 'string' || channel.length > 32768) throw new Error('系统清单过大。');
  const { document: m } = await verifySignedDocument(
    channel,
    __SYSTEM_PUBLIC_KEY_B64__,
    'system-v1',
    'system-image',
    '系统',
  );
  if (
    typeof m.version !== 'string' ||
    !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(m.version) ||
    !Number.isSafeInteger(m.sequence) ||
    m.sequence < 1 ||
    !hash(m.sha256) ||
    !Number.isSafeInteger(m.issued) ||
    !Number.isSafeInteger(m.expires) ||
    m.releaseTag !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(m.releaseTag) ||
    m.issued > Date.now() ||
    m.expires <= m.issued ||
    m.expires - m.issued > 180 * 86400000 ||
    (!historical && m.expires <= Date.now()) ||
    !Array.isArray(m.revoked) ||
    m.revoked.length > 256 ||
    !m.revoked.every(hash) ||
    new Set(m.revoked).size !== m.revoked.length ||
    m.revoked.includes(m.sha256)
  )
    throw new Error('系统清单无效或已过期。');
  return m;
}

export async function advance(state: Disk, channel: string) {
  const next = await manifest(channel);
  const previous = state.fence && (await manifest(state.fence, true));
  if (
    previous &&
    (next.sequence < previous.sequence ||
      (next.sequence === previous.sequence && state.fence !== channel) ||
      previous.revoked.some((d) => !next.revoked.includes(d)))
  )
    throw new Error('拒绝系统清单回退或撤销记录丢失。');
  state.fence = channel;
  return next;
}

export async function inspect(raw: string, fence?: string) {
  if (typeof raw !== 'string' || encoder.encode(raw).length > limit) throw new Error('系统槽为空或镜像过大。');
  const { channel, payload } = JSON.parse(raw);
  const meta = await manifest(channel);
  const policy = fence && (await manifest(fence, true));
  if (
    ![1, 2].includes(meta.kernelApi) ||
    (policy &&
      (policy.revoked.includes(meta.sha256) ||
        meta.sequence > policy.sequence ||
        (meta.sequence === policy.sequence && channel !== fence)))
  )
    throw new Error('系统不兼容或已撤销。');
  if (typeof payload !== 'string' || (await sha256(encoder.encode(payload))) !== meta.sha256)
    throw new Error('系统镜像摘要不匹配。');
  const system: System = JSON.parse(payload);
  const modules = system?.modules;
  if (
    ![system?.desktop, system?.services, system?.theme].every((v) => typeof v === 'string' && v.length) ||
    !Array.isArray(modules) ||
    modules.length > 256 ||
    modules.some(
      (m) =>
        typeof m?.id !== 'string' ||
        !/^[a-z][a-z0-9-]{0,39}$/.test(m.id) ||
        !['system', 'javascript', 'workflow', 'desktop', 'site-adapter'].includes(m.runtime) ||
        (m.runtime !== 'system' &&
          (!Number.isInteger(m.hostApiVersion) ||
            typeof m.entry !== 'string' ||
            !Array.isArray(m.capabilities) ||
            m.capabilities.some((c) => typeof c !== 'string'))) ||
        (m.service && m.runtime !== 'workflow') ||
        (m.optionalRequires !== undefined &&
          (m.runtime !== 'workflow' || !Array.isArray(m.optionalRequires) ||
            m.optionalRequires.some(name => typeof name !== 'string' || !/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)*\.v[1-9]\d*$/.test(name)))) ||
        (m.provides !== undefined &&
          (m.runtime !== 'site-adapter' || !Array.isArray(m.provides) || m.provides.some(name => typeof name !== 'string'))) ||
        (m.origins &&
          (m.runtime !== 'site-adapter' ||
            !Array.isArray(m.origins) ||
            m.origins.some(
              (o) => typeof o !== 'string' || !/^https:\/\/(?:\*\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/\*$/.test(o),
            ))) ||
        (m.network !== undefined && (m.runtime !== 'site-adapter' || !m.provides?.includes('images.generate.v1') ||
          !validImageNetwork(m.network, m.origins))) ||
        (m.dependencies &&
          (!Array.isArray(m.dependencies) ||
            m.dependencies.some(
              (id) => !modules.some((other) => other.id === id && other.runtime === 'site-adapter'),
            ))),
    ) ||
    new Set(modules.map((m) => m.id)).size !== modules.length
  )
    throw new Error('镜像组件无效。');
  return { system, meta, channel };
}
export type Image = Awaited<ReturnType<typeof inspect>>;

export async function applyPatch(raw: string, base: Image, channel: string) {
  if (encoder.encode(raw).length > limit) throw new Error('系统补丁过大。');
  const { schemaVersion, baseSha256, changes } = JSON.parse(raw);
  const sections = ['desktop', 'services', 'theme', 'modules'];
  if (schemaVersion !== 1 || baseSha256 !== base.meta.sha256 || !changes || Array.isArray(changes) ||
      typeof changes !== 'object' || Object.keys(changes).some((section) => !sections.includes(section))) {
    throw new Error('系统补丁与已安装镜像不匹配。');
  }
  const payload = JSON.stringify({ ...base.system, ...changes });
  const pat = JSON.stringify({ channel, payload });
  await inspect(pat);
  return pat;
}

export async function stage(state: Disk, raw: string, expected?: string) {
  const { channel } = await inspect(raw);
  if (expected && channel !== expected) throw new Error('镜像与发行索引不符。');
  const meta = await advance(state, channel);
  if (state.active && (await installed(state).catch(() => null))?.meta.sha256 === meta.sha256) {
    // 同一载荷续期只替换已签名的信封，保留备用系统。
    state.slots[state.active] = raw;
    delete state.pending;
    delete state.failed;
    return;
  }
  const slot = state.active === 'A' ? 'B' : 'A';
  state.slots[slot] = raw;
  state.pending = slot;
  delete state.failed;
}
export async function installed(state: Disk, slot = state.active) {
  if (!slot || !state.fence) throw new Error('尚未安装系统。');
  return inspect(state.slots[slot], state.fence);
}

async function download(tag: string, file: string, size: number, progress?: (n: number) => void) {
  const response = await fetch(releaseSource.asset(tag, file), {
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok || !releaseSource.acceptsAsset(response.url)) throw new Error('无法下载 ' + file);
  const buffer = await readLimited(response, size, '系统文件过大或无法读取。', progress);
  return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

// 先持久化撤销，再下载。中断时继续保留旧槽，下一次启动仍须复验。
export async function update(state: Disk, report?: (value: number, text: string) => void) {
  report?.(8, '正在检查系统发行通道');
  const channel = await download('os-stable', 'channel.json', 32768);
  const meta = await advance(state, channel);
  await disk.save(state);
  if (![1, 2].includes(meta.kernelApi)) throw new Error('请先更新 WebKernel。');
  if (
    !report &&
    (state.failed === channel ||
      (await installed(state).catch(() => null))?.channel === channel ||
      (state.pending && (await installed(state, state.pending).catch(() => null))?.channel === channel))
  )
    return;
  const tag = meta.releaseTag || 'os-v' + meta.version;
  const base = await installed(state).catch(() => null);
  let raw: string | undefined;
  if (base && base.meta.sha256 !== meta.sha256) {
    report?.(15, '正在检查 WebOS 系统补丁');
    try {
      raw = await applyPatch(await download(tag, 'from-' + base.meta.sha256 + '.patch', limit), base, channel);
    } catch {
      // 完整镜像使用同一目标签名和摘要，补丁缺失或失效时仍可升级。
    }
  }
  report?.(18, '正在准备 WebOS v' + meta.version);
  raw ??= await download(tag, 'WebOS-v' + meta.version + '.pat', limit, (part) =>
    report?.(18 + Math.floor(part * 46), '正在下载 WebOS v' + meta.version),
  );
  report?.(68, '正在验证系统签名与完整性');
  await stage(state, raw, channel);
  report?.(78, '正在写入系统槽 ' + state.pending);
  await disk.save(state);
}

export function profiles(image: Image) {
  setProfiles(
    image.system.modules.map((m) => ({ ...m, validate: (s: string) => JSON.parse(s) })) as Parameters<
      typeof setProfiles
    >[0],
  );
}
