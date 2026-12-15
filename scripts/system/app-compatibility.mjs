import { isInitialUnasVersion } from '../../kernel/security/release-series.mjs';

export const versionPattern = /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/;

export function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function validView(view, capabilities, controls) {
  if (controls !== undefined && (!view || !Array.isArray(controls) || controls.length > 2
    || new Set(controls).size !== controls.length || !controls.every(name => name === 'trim' || name === 'unique'))) return false;
  return view === undefined || (view?.version === 1 && Array.isArray(capabilities) && capabilities.includes('input.text')
    && Object.keys(view).every(key => ['version', 'placeholder', 'rows'].includes(key))
    && typeof view.placeholder === 'string' && !!view.placeholder.trim() && view.placeholder.length <= 120
    && Number.isInteger(view.rows) && view.rows >= 2 && view.rows <= 10);
}

export function supportedHosts(runtime, capabilities) {
  const fullOnly = ['downloads.active', 'system.idle', 'system.displays', 'events.tabs', 'events.downloads', 'events.navigation', 'events.network'];
  return ['javascript', 'workflow', 'site-adapter'].includes(runtime) && !capabilities.some(name => fullOnly.includes(name))
    ? ['full', 'standalone'] : ['full'];
}

export function validRequirements(req) {
  if (typeof req?.minimumHostVersion !== 'string' || !versionPattern.test(req.minimumHostVersion)
    || typeof req.runtime !== 'string' || !/^[a-z][a-z-]{0,39}$/.test(req.runtime)
    || !Number.isSafeInteger(req.hostApiVersion) || req.hostApiVersion < 1
    || !Array.isArray(req.capabilities) || req.capabilities.length > 16
    || new Set(req.capabilities).size !== req.capabilities.length
    || req.capabilities.some(name => typeof name !== 'string' || !/^[a-z][a-z0-9.]{0,63}$/.test(name))
    || (req.capabilities.some(name => ['input.text', 'vfs.app', 'events.tabs', 'events.downloads', 'events.navigation', 'events.network'].includes(name))
      && !isInitialUnasVersion(req.minimumHostVersion) && compareVersions(req.minimumHostVersion, '0.2.5') < 0)) return false;
  const allowed = supportedHosts(req.runtime, req.capabilities);
  return Array.isArray(req.hosts) && req.hosts.length > 0 && new Set(req.hosts).size === req.hosts.length
    && req.hosts.every(host => allowed.includes(host));
}
