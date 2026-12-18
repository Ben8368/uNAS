import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertAppCatalogCurrent, assertAppReleaseAssets } from './system/app-release-health.mjs';
import { readAppCatalog, readAppPublicKey } from './system/build-app-distribution.mjs';
import { checkChannel } from './system/check-channel.mjs';
import { sha256 } from './system/release-audit.mjs';
import { distributionRepository, downloadReleaseAsset, listReleases } from './system/release-metadata.mjs';

const version = '(?:0|[1-9]\\d{0,5})(?:\\.(?:0|[1-9]\\d{0,5})){2}';
const appTag = new RegExp(`^app-([a-z][a-z0-9-]{0,39})-v(${version})$`);
const driverTag = new RegExp(`^driver-[a-z][a-z0-9-]{0,39}-v${version}$`);
const numberedTag = new RegExp(`^(os-|core-)?v(${version})$`);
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

export async function buildPages({ output, releases, read, config, catalog, drivers, appKeys, systemKey }) {
  const available = releases.filter((release) => !release.draft)
    .sort((left, right) => Date.parse(left.published_at || 0) - Date.parse(right.published_at || 0));
  const files = new Map();
  const kernel = [];

  async function asset(release, name) {
    const key = releasePath(release.tag_name.replace(/^core-/, ''), name);
    if (files.has(key)) return files.get(key);
    const item = release.assets.find((candidate) => candidate.name === name && candidate.state === 'uploaded');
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
    if (/^\d{4}-\d{2}-\d{2}$/.test(tag)) {
      if (release.assets.some(item => item.name === 'catalog.json')) catalog = await asset(release, 'catalog.json');
      if (release.assets.some(item => item.name === 'drivers.json')) {
        drivers = await asset(release, 'drivers.json');
        try {
          const envelope = JSON.parse(drivers.toString('utf8'));
          const body = JSON.parse(Buffer.from(envelope.body, 'base64'));
          if (body.releaseTag === tag && body.driver) {
            await asset(release, body.driver.assetName || `driver-${body.driver.id}-v${body.driver.version}.json`);
          }
        } catch { /* 驱动目录签名将在客户端及发布检查中复核。 */ }
      }
      if (release.assets.some(item => item.name === 'channel.json')) {
        const channel = await asset(release, 'channel.json');
        files.set(releasePath('os-stable', 'channel.json'), channel);
        const meta = checkChannel(channel, channel, systemKey);
        const patName = `WebOS-v${meta.version}.pat`;
        if (release.assets.some(item => item.name === patName)) {
          files.set(releasePath(`os-v${meta.version}`, patName), await asset(release, patName));
        }
      }
      if (release.assets.some(item => item.name === 'catalog.json')) {
        const current = readAppCatalog(catalog, appKeys);
        for (const entry of current.apps) {
          const name = entry.assetName || `${entry.id}.wpk`;
          await asset(release, name);
        }
      }
      for (const candidate of release.assets.filter(item => /^WebKernel-v\d+\.\d+\.\d+\.zip(?:\.sig)?$/.test(item.name))) {
        await asset(release, candidate.name);
        if (candidate.name.endsWith('.zip')) kernel.push({ tag, zip: candidate.name });
      }
      continue;
    }
    if (tag === 'os-stable') names = ['channel.json'];
    else if (tag === 'apps-stable') catalog = await asset(release, 'catalog.json');
    else if (tag === 'drivers-stable') drivers = await asset(release, 'drivers.json');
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

  const channel = files.get(releasePath('os-stable', 'channel.json'));
  if (!channel) throw new Error('缺少 WebOS 稳定通道。');
  const system = checkChannel(channel, channel, systemKey);
  if (!(new RegExp(`^${version}$`)).test(system.version) || system.kernelApi !== 1) throw new Error('稳定通道版本无效。');
  const pat = files.get(releasePath('os-v' + system.version, `WebOS-v${system.version}.pat`));
  if (!pat) throw new Error('缺少稳定通道对应的 PAT。');
  const image = JSON.parse(pat);
  if (image.channel !== String(channel) || sha256(Buffer.from(image.payload)) !== system.sha256 || system.revoked.includes(system.sha256)) {
    throw new Error('稳定 PAT 与签名通道不一致。');
  }

  const runtime = JSON.parse(config);
  if (!(new RegExp(`^${version}$`)).test(runtime.latestCoreVersion) || !coreFiles.every((name) =>
      files.has(releasePath('v' + runtime.latestCoreVersion, name)))) throw new Error('缺少运行配置指定的 Core 发行资产。');
  if (!catalog) throw new Error('缺少 uNAS 稳定应用目录。');
  const signedCatalog = readAppCatalog(catalog, appKeys);
  assertAppCatalogCurrent(signedCatalog);
  assertAppReleaseAssets(signedCatalog, available, (tag, name) => {
    const release = available.find(item => item.tag_name === tag);
    if (/^\d{4}-\d{2}-\d{2}$/.test(tag)) {
      const assetName = name || signedCatalog.apps.find(entry => entry.releaseTag === tag)?.assetName || '';
      const packed = files.get(releasePath(tag, assetName));
      return packed;
    }
    return files.get(releasePath(tag, 'app-manifest.json'));
  });
  files.delete(releasePath('apps-stable', 'catalog.json'));
  files.delete(releasePath('drivers-stable', 'drivers.json'));

  const downloads = kernel.sort((a, b) => b.tag.localeCompare(a.tag, 'en', { numeric: true })).map(({ tag, zip }) =>
    `<li id="kernel-${tag}"><a href="${releasePath(tag, zip)}">${zip}</a> <a href="${releasePath(tag, zip + '.sig')}">签名</a></li>`);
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
  await mkdir(dirname(output), { recursive: true });
  await buildPages({
    output, systemKey, appKeys,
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
