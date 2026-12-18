import { compareVersions } from './system/app-compatibility.mjs';
import { planRelease as cadencePlan } from './release-plan.mjs';

export function planRelease(createdAt) {
  const plan = cadencePlan(createdAt);
  return {
    ...plan,
    title: 'uNAS ' + plan.date,
    kind: plan.kernelCadence ? 'kernel' : plan.systemCadence ? 'system' : 'daily',
  };
}

export function kernelVersion(version, config) {
  const parts = version.split('.').map(Number);
  if (!/^\d+\.\d+\.\d+$/.test(version) || parts.join('.') !== version || version === '0.0.0') {
    throw new Error('内核版本格式无效。');
  }
  const registered = Object.keys(config.releaseWindows);
  if (registered.some(item => compareVersions(item, version) > 0)) throw new Error('内核版本回退。');
  if (registered.includes(version)) parts[2]++;
  if (parts.some(n => n > 65535)) throw new Error('请在 kernel/package.json 提高内核版本。');
  return parts.join('.');
}

export function registerKernel(config, release) {
  const version = release.tag_name.slice(1);
  const build = 'github-release-' + release.id;
  const time = new Date(release.published_at).toISOString();
  if (release.draft !== false || release.prerelease !== false || !release.published_at ||
      !/^v\d+\.\d+\.\d+$/.test(release.tag_name) ||
      Object.keys(config.releaseWindows).some(item => compareVersions(item, version) > 0) ||
      !Number.isSafeInteger(release.id) || release.id < 1 || config.revokedBuildIds.includes(build) ||
      (version in config.releaseWindows && config.releaseWindows[version] !== time) ||
      (version in config.releaseBuildIds && config.releaseBuildIds[version] !== build)) {
    throw new Error('内核发布记录冲突或已撤销。');
  }
  config.releaseWindows[version] = time;
  config.releaseBuildIds[version] = build;
}

export function checkFiles(expected, actual) {
  if (expected.length !== actual.length || expected.some(name => !actual.includes(name))) {
    throw new Error('合集文件不完整或包含意外文件。');
  }
}
