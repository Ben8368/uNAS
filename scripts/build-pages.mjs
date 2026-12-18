import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertAppCatalogCurrent, assertAppReleaseAssets } from './system/app-release-health.mjs';
import { readAppCatalog, readAppPublicKey } from './system/build-app-distribution.mjs';
import { readDriverCatalog } from './system/build-driver-distribution.mjs';
import { checkPrecheckMigration } from './system/check-precheck-migration.mjs';
import { checkChannel } from './system/check-channel.mjs';
import { sha256 } from './system/release-audit.mjs';
import { datedPublications, distributionRepository, downloadReleaseAsset, listReleases, readPagesFile, uploadedAsset } from './system/release-metadata.mjs';

const version = '(?:0|[1-9]\\d{0,5})(?:\\.(?:0|[1-9]\\d{0,5})){2}';
const appTag = new RegExp(`^app-([a-z][a-z0-9-]{0,39})-v(${version})$`);
const driverTag = new RegExp(`^driver-[a-z][a-z0-9-]{0,39}-v${version}$`);
const numberedTag = new RegExp(`^(os-|core-)?v(${version})$`);
const patchPattern = /^from-[a-f0-9]{64}\.patch$/;
const datedDriver = new RegExp(`^driver-xhs-search-v${version}\\.json$`);
const kernelZip = new RegExp(`^WebKernel-v(${version})\\.zip$`);
const datedFiles = new RegExp(`^(?:[a-z][a-z0-9-]{0,39}\\.wpk|WebOS-v${version}\\.pat|WebKernel-v${version}\\.zip(?:\\.sig)?)$`);
const coreFiles = ['core.wasm', 'runtime-manifest.json', 'runtime-manifest.sig'];
const assetRoot = 'releases/download';

function releasePath(tag, name) {
  return `${assetRoot}/${tag}/${name}`;
}

async function appFiles(release, entry, readAsset) {
  const [tag, id, version] = entry;
  const bytes = await readAsset(release, 'app-manifest.json');
  const { body } = JSON.parse(bytes);
  const document = JSON.parse(Buffer.from(body, 'base64'));
  const file = document.entry?.file;
  if (document.type !== 'app-package' || document.schemaVersion !== 1 || document.id !== id ||
      document.version !== version || !/^[a-z][a-z0-9-]{0,48}\.(?:js|json)$/.test(file) || file === 'app-manifest.json') {
    throw new Error(`${tag} 的应用发行清单无效。`);
  }
  const source = await readAsset(release, file);
  if (source.length !== document.entry.size || sha256(source) !== document.entry.sha256 ||
      /sourceMappingURL|-----BEGIN [\w ]*PRIVATE KEY-----/.test(source.toString('utf8'))) {
    throw new Error(`${tag} 的应用入口校验失败。`);
  }
  return release.assets.some((asset) => asset.name === id + '.wpk')
    ? ['app-manifest.json', file, id + '.wpk'] : ['app-manifest.json', file];
}

export async function buildPages({ output, releases, read, config, catalog, drivers, appKeys, driverKey, systemKey, readPublished, requiredTag }) {
  const available = releases.filter(release => !release.draft);
  const dates = datedPublications(available);
  if (requiredTag && dates[0]?.tag_name !== requiredTag) throw new Error('Pages 未找到本次完成的日期 Release。');
  const current = dates[0];
  const currentSystem = dates.find(release => release.assets.some(asset => asset.name === 'channel.json'));
  const currentKernel = dates.find(release => release.assets.some(asset => kernelZip.test(asset.name)));
  const runtime = JSON.parse(config);
  const files = new Map();
  const kernel = [];

  async function asset(release, name) {
    const key = releasePath(release.tag_name.replace(/^core-/, ''), name);
    if (files.has(key)) return files.get(key);
    const item = uploadedAsset(release, name);
    if (!item || !Number.isSafeInteger(item.size) || item.size < 1 || item.size > 32 * 1024 * 1024)
      throw new Error(`${key} 缺失或超出发行文件大小限制。`);
    const bytes = await read(release.tag_name, name);
    if (bytes.length !== item.size || item.digest !== 'sha256:' + sha256(bytes)) throw new Error(`${key} 摘要不匹配。`);
    files.set(key, bytes);
    return bytes;
  }

  for (const release of available) {
    const tag = release.tag_name;
    const entry = appTag.exec(tag);
    const numbered = numberedTag.exec(tag);
    let names;
    if (/^\d{4}-\d{2}-\d{2}$/.test(tag)) continue;
    if (tag === 'os-stable' && !currentSystem) names = ['channel.json'];
    else if (tag === 'apps-stable' && !current) catalog = await asset(release, 'catalog.json');
    else if (tag === 'drivers-stable' && !current) drivers = await asset(release, 'drivers.json');
    else if (entry && release.assets.some((item) => item.name === 'app-manifest.json')) names = await appFiles(release, entry, asset);
    else if (driverTag.test(tag) && release.assets.some((item) => item.name === 'driver.json')) names = ['driver.json'];
    else if (numbered && !release.prerelease) {
      const [, component, releaseVersion] = numbered;
      if (component === 'os-') {
        const pat = `WebOS-v${releaseVersion}.pat`;
        if (release.assets.some((item) => item.name === pat)) {
          names = [pat, ...release.assets.map((item) => item.name).filter((name) => /^from-[a-f0-9]{64}\.patch$/.test(name))];
        }
      } else if (component === 'core-') {
        if (coreFiles.every((name) => release.assets.some((item) => item.name === name))) names = coreFiles;
      } else {
        const zip = `WebKernel-${tag}.zip`;
        if ([zip, zip + '.sig'].every((name) => release.assets.some((item) => item.name === name))) {
          names = [zip, zip + '.sig'];
          kernel.push({ tag, zip });
        }
      }
    }
    if (names) for (const name of names) await asset(release, name);
  }

  function compatibilityAsset(tag, name, bytes) {
    const key = releasePath(tag, name);
    const existing = files.get(key);
    if (existing && !bytes.equals(existing)) throw new Error(`${key} 的同版本兼容资产字节不同。`);
    files.set(key, bytes);
  }

  for (const release of dates) {
    const tag = release.tag_name;
    for (const { name } of release.assets) {
      if (!datedFiles.test(name) && !datedDriver.test(name) && !patchPattern.test(name)) continue;
      try {
        await asset(release, name);
      } catch (error) {
        // 当前索引引用的资产在创建索引前单独验证。
        console.warn(error.message);
      }
    }
    for (const { name } of release.assets) {
      const match = kernelZip.exec(name);
      if (!match) continue;
      const version = match[1];
      const published = Date.parse(release.published_at);
      const buildId = 'github-release-' + release.id;
      if (runtime.releaseTags?.[version] !== tag || runtime.releaseBuildIds?.[version] !== buildId
        || !Number.isFinite(published) || runtime.releaseWindows?.[version] !== new Date(published).toISOString()) {
        if (release === currentKernel) throw new Error(`${tag} 的 WebKernel 发布登记不一致。`);
        continue;
      }
      if (runtime.revokedBuildIds?.includes(buildId)) continue;
      if (!files.has(releasePath(tag, name)) || !files.has(releasePath(tag, name + '.sig'))) {
        if (release === currentKernel) throw new Error(`${tag} 的 WebKernel ZIP 或签名缺失。`);
        continue;
      }
      kernel.push({ tag, zip: name });
    }
  }

  const channel = currentSystem ? await asset(currentSystem, 'channel.json') : files.get(releasePath('os-stable', 'channel.json'));
  if (!channel) throw new Error('缺少 WebOS 稳定通道。');
  const system = checkChannel(channel, channel, systemKey);
  if (!(new RegExp(`^${version}$`)).test(system.version) || ![1, 2].includes(system.kernelApi) || system.issued > Date.now()
    || system.releaseTag !== currentSystem?.tag_name) throw new Error('稳定通道版本或发布坐标无效。');
  const patName = `WebOS-v${system.version}.pat`;
  const systemAlias = 'os-v' + system.version;
  const pat = currentSystem ? await asset(currentSystem, patName) : files.get(releasePath(systemAlias, patName));
  if (!pat) throw new Error('缺少稳定通道对应的 PAT。');
  const image = JSON.parse(pat);
  if (image.channel !== String(channel) || typeof image.payload !== 'string' || sha256(image.payload) !== system.sha256
    || system.revoked.includes(system.sha256)) throw new Error('稳定 PAT 与签名通道不一致。');
  files.set(releasePath('os-stable', 'channel.json'), channel);
  files.set(releasePath(systemAlias, patName), pat);
  if (currentSystem) {
    for (const { name } of currentSystem.assets.filter(item => patchPattern.test(item.name))) {
      files.set(releasePath(systemAlias, name), await asset(currentSystem, name));
    }
  }

  if (!(new RegExp(`^${version}$`)).test(runtime.latestCoreVersion) || !coreFiles.every((name) =>
      files.has(releasePath('v' + runtime.latestCoreVersion, name)))) throw new Error('缺少运行配置指定的 Core 发行资产。');
  if (current) catalog = await asset(current, 'catalog.json');
  if (!catalog) throw new Error('缺少 uNAS 稳定应用目录。');
  const signedCatalog = readAppCatalog(catalog, appKeys);
  assertAppCatalogCurrent(signedCatalog);
  if (current) {
    for (const entry of signedCatalog.apps) {
      if (entry.releaseTag !== current.tag_name || !/^[a-z][a-z0-9-]{0,39}$/.test(entry.id)
        || !(new RegExp(`^${version}$`)).test(entry.version)) throw new Error('应用目录发布坐标无效。');
      const name = `${entry.id}.wpk`;
      compatibilityAsset(`app-${entry.id}-v${entry.version}`, name, await asset(current, name));
    }
  }
  assertAppReleaseAssets(signedCatalog, available, (tag, name = 'app-manifest.json') => files.get(releasePath(tag, name)));
  if (current && readPublished) {
    const stable = available.find(release => release.tag_name === 'apps-stable');
    const deployed = await readPublished('registry/catalog.json') ?? (stable && await asset(stable, 'catalog.json'));
    const prior = readAppCatalog(deployed, appKeys);
    if (deployed && (prior.sequence > signedCatalog.sequence
      || prior.sequence === signedCatalog.sequence && sha256(deployed) !== sha256(catalog)
      || prior.revokedManifestDigests.some(digest => !signedCatalog.revokedManifestDigests.includes(digest)))) {
      throw new Error('应用目录回退、同序号内容冲突或缺少已部署的撤销记录。');
    }
    await checkPrecheckMigration(prior, signedCatalog, systemKey, async path => String(files.get(assetRoot + '/' + path)));
  }

  if (current) drivers = await asset(current, 'drivers.json');
  if (drivers) {
    const signedDrivers = readDriverCatalog(drivers, driverKey);
    const driver = signedDrivers.driver;
    if (current && (signedDrivers.releaseTag !== current.tag_name || driver && driver.releaseTag !== current.tag_name)) {
      throw new Error('驱动目录发布坐标无效。');
    }
    if (!(Date.parse(signedDrivers.issuedAt) <= Date.now() && Date.now() < Date.parse(signedDrivers.expiresAt)
      && Date.parse(signedDrivers.expiresAt) - Date.parse(signedDrivers.issuedAt) <= 30 * 86400000)) {
      throw new Error('签名驱动目录有效期无效。');
    }
    if (current && readPublished) {
      const deployed = await readPublished('registry/drivers.json');
      const prior = readDriverCatalog(deployed, driverKey);
      if (deployed && (prior.sequence > signedDrivers.sequence
        || prior.sequence === signedDrivers.sequence && sha256(deployed) !== sha256(drivers)
        || prior.revokedDigests.some(digest => !signedDrivers.revokedDigests.includes(digest)))) {
        throw new Error('驱动目录回退、同序号内容冲突或缺少已部署的撤销记录。');
      }
    }
    if (driver) {
      const tag = `driver-${driver.id}-v${driver.version}`;
      const bytes = current ? await asset(current, driver.assetName ?? tag + '.json') : files.get(releasePath(tag, 'driver.json'));
      if (!bytes || sha256(bytes) !== driver.sha256) throw new Error('驱动资产缺失或摘要不一致。');
      compatibilityAsset(tag, 'driver.json', bytes);
    }
  }
  files.delete(releasePath('apps-stable', 'catalog.json'));
  files.delete(releasePath('drivers-stable', 'drivers.json'));

  const downloads = kernel.sort((a, b) => b.zip.localeCompare(a.zip, 'en', { numeric: true })).map(({ tag, zip }) => {
    const alias = tag.startsWith('v') ? '' : `<span id="kernel-${zip.slice('WebKernel-'.length, -4)}"></span>`;
    return `<li id="kernel-${tag}">${alias}<a href="${releasePath(tag, zip)}">${zip}</a> <a href="${releasePath(tag, zip + '.sig')}">签名</a></li>`;
  });
  files.set('index.html', '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>uNAS</title>' +
    '<h1>uNAS</h1><h2>WebKernel 下载</h2><ul>' + downloads.join('') + '</ul>' +
    '<p>解压后在 Chrome 扩展管理页开启开发者模式，加载 WebKernel。打开扩展即可安装 WebOS。</p></html>');
  files.set('runtime-config.json', config);
  files.set('registry/catalog.json', catalog);
  if (drivers) files.set('registry/drivers.json', drivers);
  await mkdir(output);
  for (const [name, bytes] of files) {
    const destination = join(output, name);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = resolve(process.argv[2] || 'dist/pages');
  const registry = new URL('../registry/', import.meta.url);
  const appKeys = ['CORE_APP_PUBLIC_KEY_B64', 'CORE_APP_PREVIOUS_PUBLIC_KEY_B64']
    .filter((name) => process.env[name]).map((name) => readAppPublicKey(name, process.env[name]));
  if (!process.env.SYSTEM_PUBLIC_KEY_B64 || !appKeys.length) throw new Error('Pages 组装需要系统及应用发行公钥。');
  const systemKey = readAppPublicKey('SYSTEM_PUBLIC_KEY_B64', process.env.SYSTEM_PUBLIC_KEY_B64);
  const driverKey = readAppPublicKey('CORE_DRIVER_PUBLIC_KEY_B64', process.env.CORE_DRIVER_PUBLIC_KEY_B64);
  await mkdir(dirname(output), { recursive: true });
  await buildPages({
    output, systemKey, appKeys, driverKey,
    requiredTag: process.env.PAGES_RELEASE_TAG || undefined,
    readPublished: path => readPagesFile(path, true),
    releases: listReleases(distributionRepository),
    config: await readFile(new URL('../registry/runtime-config.json', import.meta.url)),
    catalog: await readFile(new URL('catalog.json', registry)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }),
    drivers: await readFile(new URL('drivers.json', registry)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }),
    read: (tag, name) => downloadReleaseAsset(distributionRepository, tag, name),
  });
}
