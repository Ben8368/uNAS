import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { compareVersions } from './system/app-compatibility.mjs';
import { kernelVersion } from './scheduled-release.mjs';

const versionPattern = /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/;
const dateTag = /^\d{4}-\d{2}-\d{2}$/;

export function selectKernelVersion(config, version, release) {
  const registered = Object.keys(config.releaseTags ?? {}).find(item => config.releaseTags[item] === release.tag_name);
  const selected = registered ?? kernelVersion(version, config);
  registerKernelRelease(config, selected, release);
  return selected;
}

export function registerKernelRelease(config, version, release) {
  if (!versionPattern.test(version) || version === '0.0.0') throw new Error('内核版本格式无效。');
  if (!release || release.draft !== false || release.prerelease !== false || !dateTag.test(release.tag_name)
    || !Number.isSafeInteger(release.id) || release.id < 1 || typeof release.published_at !== 'string') {
    throw new Error('内核日期 Release 记录无效。');
  }
  const published = Date.parse(release.published_at);
  if (!Number.isFinite(published)) throw new Error('内核日期 Release 发布时间无效。');
  const releasedAt = new Date(published).toISOString();
  if (!config.releaseWindows || typeof config.releaseWindows !== 'object' || Array.isArray(config.releaseWindows)
    || !config.releaseBuildIds || typeof config.releaseBuildIds !== 'object' || Array.isArray(config.releaseBuildIds)) {
    throw new Error('运行配置缺少内核发布登记字段。');
  }
  if (!Array.isArray(config.revokedBuildIds)) config.revokedBuildIds = [];
  const buildId = 'github-release-' + release.id;
  if (config.revokedBuildIds.includes(buildId)) throw new Error('内核构建已撤销。');
  if (Object.keys(config.releaseWindows).some(item => compareVersions(item, version) > 0)) {
    throw new Error('内核版本回退。');
  }
  if (version in config.releaseWindows && config.releaseWindows[version] !== releasedAt) {
    throw new Error('内核版本的首次发布时间不可覆盖。');
  }
  if (version in config.releaseBuildIds && config.releaseBuildIds[version] !== buildId) {
    throw new Error('内核版本的构建记录不可覆盖。');
  }
  config.releaseWindows[version] = releasedAt;
  config.releaseBuildIds[version] = buildId;
  config.releaseTags ??= {};
  if (version in config.releaseTags && config.releaseTags[version] !== release.tag_name) {
    throw new Error('内核版本的日期 Release 标签不可覆盖。');
  }
  config.releaseTags[version] = release.tag_name;
  return config;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , configPath, releasePath, version] = process.argv;
  if (!configPath || !releasePath || !version) throw new Error('用法：node scripts/register-kernel-release.mjs <配置> <Release> <版本>');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const release = JSON.parse(await readFile(releasePath, 'utf8'));
  if (version === '--prepare') {
    const kernelPackage = JSON.parse(await readFile('kernel/package.json'));
    kernelPackage.version = selectKernelVersion(config, kernelPackage.version, release);
    await writeFile('kernel/package.json', JSON.stringify(kernelPackage, null, 2) + '\n');
    console.log(kernelPackage.version);
    process.exit(0);
  }
  registerKernelRelease(config, version, release);
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n');
}
