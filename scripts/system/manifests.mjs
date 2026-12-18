import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, validView, versionPattern as version } from './app-compatibility.mjs';
import { isInitialUnasVersion } from '../../kernel/security/release-series.mjs';
import systemApps from '../../packages/runtime-sdk/system-apps.json' with { type: 'json' };
export const reservedIds = new Set(['kernel', ...Object.values(systemApps)]);
const root = fileURLToPath(new URL('../../', import.meta.url)),
  identifier = /^[a-z][a-z0-9-]{0,39}$/,
  profiles = {
    javascript: { versions: [1, 3], entry: 'app.js' },
    desktop: { versions: [4], entry: 'desktop.json' },
    'site-adapter': { versions: [5], entry: 'site-adapter.json' },
    workflow: { versions: [2] },
  };
function validDriverCapabilities(names) {
  return Array.isArray(names) && names.length > 0 && names.length <= 16 && new Set(names).size === names.length
    && names.every(name => typeof name === 'string' && name.length <= 64 && /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)*\.v[1-9]\d*$/.test(name));
}

function validNetwork(network, origins) {
  try {
    const page = new URL(network.page);
    return page.protocol === 'https:' && !page.username && !page.password && !page.port && !page.hash
      && origins?.includes(page.origin + '/*') && typeof network.modulePattern === 'string'
      && network.modulePattern.startsWith('^/') && network.modulePattern.endsWith('$')
      && network.modulePattern.length <= 120 && !/[()|{}]/.test(network.modulePattern)
      && (new RegExp(network.modulePattern), true)
      && /^[a-zA-Z_$][\w$]{0,40}$/.test(network.clientExport)
      && /^\/[a-zA-Z0-9_/-]{0,80}$/.test(network.clientBasePath) && !network.clientBasePath.endsWith('/')
      && Object.keys(network.routes).length === 6
      && ['upload-init', 'upload-chunk', 'upload-complete', 'submit', 'status', 'profile'].every(key =>
        /^\/[a-zA-Z0-9_/-]{1,200}$/.test(network.routes[key]) && !network.routes[key].includes('//')
          && network.routes[key].startsWith(network.clientBasePath + '/'));
  } catch { return false; }
}

export function validateManifest(meta, id) {
  const { runtime, hostApiVersion: api, capabilities, dependencies = [], window } = meta,
    profile = Object.hasOwn(profiles, runtime) && profiles[runtime],
    entry = profile?.entry ?? meta.entry,
    allowed =
      runtime === 'javascript'
        ? api === 1
          ? ['sample.read']
          : ['input.text', 'sample.records', 'host.capabilities', 'storage.app', 'system.memory', 'system.idle', 'crypto.sha256',
            'system.platform', 'system.cpu', 'system.displays', 'downloads.active', 'vfs.app', 'events.tabs', 'events.downloads', 'events.navigation', 'events.network']
        : runtime === 'workflow'
          ? Object.keys(meta.labels ?? {})
          : [];
  if (
    !identifier.test(id) ||
    reservedIds.has(id) ||
    typeof meta.id !== 'string' || !identifier.test(meta.id) || reservedIds.has(meta.id) ||
    (meta.entry !== undefined && meta.entry !== entry) ||
    (runtime === 'workflow' && !entry?.endsWith('.json')) ||
    (runtime !== 'site-adapter' && (meta.service !== undefined || meta.provides !== undefined)) ||
    (meta.origins !== undefined && (runtime !== 'site-adapter' || !Array.isArray(meta.origins)
      || meta.origins.some(origin => typeof origin !== 'string' || !/^https:\/\/(?:\*\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/\*$/.test(origin)))) ||
    (meta.network !== undefined && (runtime !== 'site-adapter' || !meta.provides?.includes('images.generate.v1')
      || !validNetwork(meta.network, meta.origins))) ||
    (runtime === 'site-adapter' && (typeof meta.service !== 'string' || !validDriverCapabilities(meta.provides))) ||
    (meta.requires !== undefined && (runtime !== 'workflow' || !validDriverCapabilities(meta.requires))) ||
    (meta.optionalRequires !== undefined && (runtime !== 'workflow' || !validDriverCapabilities(meta.optionalRequires)
      || meta.optionalRequires.some(name => meta.requires?.includes(name)))) ||
    (meta.replaces !== undefined && (runtime !== 'workflow' || !Array.isArray(meta.replaces) ||
      meta.replaces.some(name => typeof name !== 'string' || !identifier.test(name) || name === meta.id || reservedIds.has(name)))) ||
    meta.schemaVersion !== 1 ||
    (meta.sdk !== undefined && (![2, 3].includes(meta.sdk) || runtime !== 'javascript' || api !== 3)) ||
    (meta.sourceDirectory !== undefined && (runtime === 'site-adapter' || typeof meta.sourceDirectory !== 'string' || meta.sourceDirectory !== id)) ||
    meta.kernelApi !== 1 ||
    meta.osApi !== 1 ||
    !profile ||
    !profile.versions.includes(api) ||
    typeof meta.version !== 'string' || !version.test(meta.version) ||
    typeof meta.minimumHostVersion !== 'string' || !version.test(meta.minimumHostVersion) ||
    typeof meta.title !== 'string' ||
    !meta.title.trim() ||
    meta.title.length > 80 ||
    typeof meta.description !== 'string' ||
    meta.description.length > 240 ||
    !Array.isArray(capabilities) ||
    ((meta.view !== undefined || meta.controls !== undefined) && (meta.sdk !== 3 || !validView(meta.view, capabilities, meta.controls))) ||
    (meta.sdk !== 3 && capabilities.some(name => ['vfs.app', 'events.tabs', 'events.downloads', 'events.navigation', 'events.network'].includes(name))) ||
    ((meta.sdk === 3 || capabilities.includes('input.text')) && !isInitialUnasVersion(meta.minimumHostVersion)
      && compareVersions(meta.minimumHostVersion, '0.2.5') < 0) ||
    capabilities.length > 16 ||
    new Set(capabilities).size !== capabilities.length ||
    capabilities.some((c) => !allowed.includes(c) || !/^[a-z][a-z0-9.]{0,63}$/.test(c)) ||
    !Array.isArray(dependencies) ||
    dependencies.length > 16 ||
    new Set(dependencies).size !== dependencies.length ||
    dependencies.some((dep) => typeof dep !== 'string' || dep === meta.id || !identifier.test(dep)) ||
    (runtime !== 'workflow' && dependencies.length) ||
    (runtime === 'workflow' && !capabilities.length) ||
    Boolean(meta.ui) !== ['desktop', 'workflow'].includes(runtime) ||
    Boolean(meta.validator) !== ['site-adapter', 'workflow'].includes(runtime) ||
    (meta.background && runtime !== 'workflow') ||
    (meta.legacyBefore && !version.test(meta.legacyBefore)) ||
    (window && ![window.width, window.height].every((n) => Number.isInteger(n) && n >= 320 && n <= 4096)) ||
    typeof entry !== 'string' ||
    !/^[a-z][a-z0-9-]{0,48}\.(?:js|json)$/.test(entry) ||
    [meta.ui, meta.background, meta.validator, meta.service].some(
      (p) => p !== undefined && (typeof p !== 'string' || !/^(?:src\/)?[a-zA-Z][\w-]*\.tsx?$/.test(p)),
    ) ||
    (meta.icon && meta.icon !== 'icon.png')
  )
    throw new Error(`无效的应用清单或 API 版本：${id}`);
  return { ...meta, entry, dependencies };
}
export async function discoverApps(base = root) {
  const modules = [];
  for (const dir of ['apps', 'drivers'])
    for (const d of await readdir(join(base, dir), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const folder = join(base, dir, d.name);
      const meta = validateManifest(
        JSON.parse(await readFile(join(folder, 'app.manifest.json'), 'utf8')),
        d.name,
      );
      if ((dir === 'drivers') !== (meta.runtime === 'site-adapter')) throw Error('应用或驱动目录不匹配');
      if (dir === 'apps' && (meta.sourceDirectory ?? meta.id) !== d.name) throw Error('应用源码目录与清单不符');
      for (const f of [meta.entry, meta.icon, meta.ui, meta.validator, meta.service, meta.background].filter(Boolean))
        if (!(await lstat(join(folder, f))).isFile()) throw Error(`无效的入口：${f}`);
      if (meta.runtime === 'desktop' && JSON.parse(await readFile(join(folder, meta.entry))).app !== meta.id)
        throw Error('桌面入口不匹配');
      modules.push({ ...meta, dir: `${dir}/${d.name}`, folder });
    }
  const ids = new Map(modules.map((m) => [m.id, m]));
  if (modules.length > 128 || ids.size !== modules.length) throw Error('应用 ID 重复或数量超过上限');
  for (const m of modules) {
    if (m.dependencies.some((id) => ids.get(id)?.runtime !== 'site-adapter'))
      throw Error(`驱动依赖无效：${m.id}`);
    for (const capability of m.requires ?? []) {
      const matches = m.dependencies.filter(id => ids.get(id).provides.includes(capability));
      if (matches.length !== 1) throw Error(`${m.id} 的能力 ${capability} 需要唯一的驱动依赖`);
    }
  }
  return modules.sort((a, b) => (a.id < b.id ? -1 : 1));
}
