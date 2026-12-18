import { releaseSource } from './release-source';
import { PlatformError } from '../ipc/errors';

const configUrl = releaseSource.index('runtime-config.json');

export function compareVersions(left: string, right: string): number {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
}

export async function readCoreConfig(): Promise<any> {
  let response: Response;
  try {
    response = await fetch(configUrl, {
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new PlatformError('CORE_CONFIG_UNAVAILABLE', '无法从 GitHub 读取 WebOS 运行配置，请检查网络后重试。');
  }
  if (response.status === 404) throw new Error('uNAS 运行配置不可访问，核验任务已停用。');
  if (!response.ok) throw new Error(`WebOS 运行配置读取失败 (HTTP ${response.status})。`);
  const config = await response.json().catch(() => null);
  const releaseTagsValid = config?.releaseTags === undefined ||
    typeof config.releaseTags === 'object' && !Array.isArray(config.releaseTags) &&
    Object.values(config.releaseTags).every(tag => typeof tag === 'string' && /^(?:v\d+\.\d+\.\d+|\d{4}-\d{2}-\d{2})$/.test(tag));
  if (config?.schemaVersion !== 2 || typeof config.enabled !== 'boolean'
    || !/^\d+\.\d+\.\d+$/.test(config.minimumExtensionVersion || '')
    || !/^\d+\.\d+\.\d+$/.test(config.minimumCoreVersion || '')
    || !/^\d+\.\d+\.\d+$/.test(config.latestCoreVersion || '') || !config.releaseWindows
    || typeof config.releaseWindows !== 'object'
    || !releaseTagsValid
    || !Array.isArray(config.revokedBuildIds)) {
    throw new Error('WebOS 运行配置格式无效，或需要更新扩展。');
  }
  return config;
}

export async function loadCoreConfig(): Promise<any> {
  const config = await readCoreConfig();
  if (!config.enabled) throw new Error(config.maintenanceMessage?.trim() || 'WebOS 已暂停核验任务。');
  const version = chrome.runtime.getManifest().version;
  if (compareVersions(version, config.minimumExtensionVersion) < 0) throw new Error('扩展版本过旧，请从 uNAS 下载页获取新版 WebKernel。');
  return config;
}
