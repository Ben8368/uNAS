import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertAppCatalogAvailability, assertAppCatalogCurrent, assertAppReleaseAssets } from './app-release-health.mjs';
import { readAppCatalog, readAppPublicKey } from './build-app-distribution.mjs';
import { readDriverCatalog } from './build-driver-distribution.mjs';
import { checkChannel } from './check-channel.mjs';
import { sha256 } from './release-audit.mjs';
import { datedPublications, distributionRepository, downloadReleaseAsset, listReleases, readPagesFile, stableReleaseByTag } from './release-metadata.mjs';
import { assertKernelReleaseHealth } from './kernel-release-health.mjs';

const dateTag = /^\d{4}-\d{2}-\d{2}$/;
const version = /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/;
const config = JSON.parse(readFileSync(new URL('../../registry/runtime-config.json', import.meta.url), 'utf8'));
const releases = listReleases(distributionRepository).filter(release => !release.draft);
const dates = datedPublications(releases);

function assets(release) {
  return new Set(release.assets.filter(asset => asset.state === 'uploaded' && asset.size > 0).map(asset => asset.name));
}

function stable(tag) {
  const release = releases.find(item => item.tag_name === tag);
  if (!release) throw new Error(`没有公开的 ${tag} Release。`);
  return release;
}

const appKeys = ['CORE_APP_PUBLIC_KEY_B64', 'CORE_APP_PREVIOUS_PUBLIC_KEY_B64']
  .filter(name => process.env[name]).map(name => readAppPublicKey(name, process.env[name]));
if (!appKeys.length) throw new Error('CORE_APP_PUBLIC_KEY_B64 is required.');
const appRelease = dates[0] ?? stable('apps-stable');
const catalogBytes = downloadReleaseAsset(distributionRepository, appRelease.tag_name, 'catalog.json');
const catalog = readAppCatalog(catalogBytes, appKeys);
assertAppCatalogCurrent(catalog);
if (dates.length && catalog.apps.some(entry => entry.releaseTag !== appRelease.tag_name)) {
  throw new Error(`${appRelease.tag_name} 的应用目录包含其他日期 Release 的资产。`);
}
const packages = assertAppReleaseAssets(catalog, releases, (tag, name) => {
  return downloadReleaseAsset(distributionRepository, tag, name ?? 'app-manifest.json');
});

if (!process.env.CORE_DRIVER_PUBLIC_KEY_B64) throw new Error('CORE_DRIVER_PUBLIC_KEY_B64 is required.');
const driverKey = createPublicKey({
  key: Buffer.from(process.env.CORE_DRIVER_PUBLIC_KEY_B64 || '', 'base64'), format: 'der', type: 'spki',
});
const driverRelease = dates[0] ?? stable('drivers-stable');
const driverBytes = downloadReleaseAsset(distributionRepository, driverRelease.tag_name, 'drivers.json');
const driverCatalog = readDriverCatalog(driverBytes, driverKey);
const driverDate = dateTag.test(driverRelease.tag_name) ? driverRelease.tag_name : undefined;
if (driverCatalog.releaseTag !== driverDate) throw new Error(`${driverRelease.tag_name} 的驱动目录来源不一致。`);
if (driverCatalog.driver) {
  const driver = driverCatalog.driver;
  if (driver.releaseTag !== driverDate) throw new Error(`${driverRelease.tag_name} 的驱动资产来源不一致。`);
  const assetTag = `driver-${driver.id}-v${driver.version}`;
  const name = driverDate ? driver.assetName ?? assetTag + '.json' : 'driver.json';
  const bytes = downloadReleaseAsset(distributionRepository, driverDate ?? assetTag, name);
  if (sha256(bytes) !== driverCatalog.driver.sha256) throw new Error('驱动摘要不一致。');
}

if (!version.test(config.latestCoreVersion)) throw new Error('运行配置中的 Core 版本无效。');
const core = stableReleaseByTag(releases, `core-v${config.latestCoreVersion}`);
for (const name of ['core.wasm', 'runtime-manifest.json', 'runtime-manifest.sig']) {
  if (!assets(core).has(name)) throw new Error(`${core.tag_name} 缺少 ${name}。`);
  const bytes = downloadReleaseAsset(distributionRepository, core.tag_name, name);
  const item = core.assets.find(asset => asset.name === name);
  if (item.digest !== `sha256:${sha256(bytes)}`) throw new Error(`${core.tag_name}/${name} 摘要不一致。`);
}

const systemRelease = dates.find(item => item.assets.some(asset => asset.name === 'channel.json')) ?? stable('os-stable');
const systemKey = readAppPublicKey('SYSTEM_PUBLIC_KEY_B64', process.env.SYSTEM_PUBLIC_KEY_B64);
const channel = downloadReleaseAsset(distributionRepository, systemRelease.tag_name, 'channel.json');
const system = checkChannel(channel, channel, systemKey);
if (!version.test(system.version) || ![1, 2].includes(system.kernelApi) || system.issued > Date.now()) throw new Error('系统通道版本或签发时间无效。');
const systemDate = dateTag.test(systemRelease.tag_name) ? systemRelease.tag_name : undefined;
if (system.releaseTag !== systemDate) throw new Error(`${systemRelease.tag_name} 的系统通道来源不一致。`);
const patName = `WebOS-v${system.version}.pat`;
const patRelease = systemDate ? systemRelease : stable('os-v' + system.version);
if (!assets(patRelease).has(patName)) throw new Error(`${patRelease.tag_name} 缺少 ${patName}。`);
const pat = JSON.parse(downloadReleaseAsset(distributionRepository, patRelease.tag_name, patName));
if (pat.channel !== channel.toString('utf8') || sha256(Buffer.from(pat.payload)) !== system.sha256 || system.revoked.includes(system.sha256)) {
  throw new Error('系统通道与 PAT 不一致或已撤销。');
}

const kernelVersion = JSON.parse(readFileSync(new URL('../../kernel/package.json', import.meta.url), 'utf8')).version;
const kernelZip = `WebKernel-v${kernelVersion}.zip`;
const kernelRelease = dates.find(item => item.assets.some(asset => asset.name === kernelZip))
  ?? stableReleaseByTag(releases, 'v' + kernelVersion);
const kernelAssets = assets(kernelRelease);
if (!kernelAssets.has(kernelZip) || !kernelAssets.has(kernelZip + '.sig')) throw new Error(`${kernelRelease.tag_name} 缺少 WebKernel ZIP 或签名。`);
const scratch = mkdtempSync(join(tmpdir(), 'unas-release-health-'));
let kernelMeta;
try {
  const zipPath = join(scratch, kernelZip);
  writeFileSync(zipPath, downloadReleaseAsset(distributionRepository, kernelRelease.tag_name, kernelZip));
  const [tool, flag] = process.platform === 'win32' ? ['tar.exe', '-xOf'] : ['unzip', '-p'];
  kernelMeta = JSON.parse(execFileSync(tool, [flag, zipPath, 'WebKernel/build-meta.json'], { maxBuffer: 16 * 1024 }));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (kernelMeta.schemaVersion !== 4 || kernelMeta.projectName !== 'webkernel' || kernelMeta.version !== kernelVersion || kernelMeta.webosSha) {
  throw new Error('WebKernel 发布元数据无效。');
}
const { remaining } = assertKernelReleaseHealth(config, kernelRelease, kernelMeta);
if (remaining <= 7 * 86400000) console.log('::warning::WebKernel 授权将在 7 天内到期。');
const modules = JSON.parse(pat.payload).modules;
if (!Array.isArray(modules)) throw new Error('WebOS 模块清单无效。');
assertAppCatalogAvailability(catalog, packages, modules, kernelMeta.version);
for (const name of [kernelZip, kernelZip + '.sig']) {
  const bytes = downloadReleaseAsset(distributionRepository, kernelRelease.tag_name, name);
  const item = kernelRelease.assets.find(asset => asset.name === name);
  if (item.digest !== `sha256:${sha256(bytes)}`) throw new Error(`${kernelRelease.tag_name}/${name} 摘要不一致。`);
}

const [deployedConfig, deployedCatalog, deployedDrivers, deployedChannel, deployedIndex] = await Promise.all([
  readPagesFile('runtime-config.json'),
  readPagesFile('registry/catalog.json'),
  readPagesFile('registry/drivers.json'),
  readPagesFile('releases/download/os-stable/channel.json'),
  readPagesFile('index.html'),
]);
assertKernelReleaseHealth(JSON.parse(deployedConfig), kernelRelease, kernelMeta);
if (!deployedCatalog.equals(catalogBytes) || !deployedDrivers.equals(driverBytes) || !deployedChannel.equals(channel)
  || !String(deployedIndex).includes(`href="releases/download/${kernelRelease.tag_name}/${kernelZip}"`)) {
  throw new Error('Pages 的下载索引、目录或 WebOS 通道与当前发行不一致。');
}

console.log(`已核对日期 Release：应用 ${appRelease.tag_name}、驱动 ${driverRelease.tag_name}、系统 ${systemRelease.tag_name}、内核 ${kernelRelease.tag_name}；Core ${core.tag_name}。`);
