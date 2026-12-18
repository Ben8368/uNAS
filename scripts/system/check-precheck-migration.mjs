import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { compareVersions, versionPattern } from './app-compatibility.mjs';
import { readAppCatalog, readAppPublicKey } from './build-app-distribution.mjs';
import { checkChannel } from './check-channel.mjs';
import { sha256 } from './release-audit.mjs';
import source from '../../kernel/release-source.json' with { type: 'json' };

async function readPagesAsset(path) {
  const response = await fetch(new URL('releases/download/' + path, source.pagesBase), {
    redirect: 'error', signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`Pages 下载 ${path} 失败，HTTP ${response.status}。`);
  return response.text();
}

// 只在撤下旧入口的那次发布检查迁移。正常续期和后续紧急撤销不需要回读 PAT。
export async function checkPrecheckMigration(prior, next, systemKey, read = readPagesAsset) {
  if (!prior.apps.some(app => app.id === 'place-list') || next.apps.some(app => app.id === 'place-list')) return;
  const offer = next.apps.find(app => app.id === 'location-check');
  if (offer?.requirements?.runtime !== 'workflow' || !offer.requirements.hosts.includes('full')
      || next.revokedManifestDigests.includes(offer.manifestSha256)) {
    throw new Error('移除地点清单预检前，应用目录必须提供可用的 AutoOAI。');
  }
  const channel = await read('os-stable/channel.json');
  const image = checkChannel(channel, channel, systemKey);
  if (![1, 2].includes(image.kernelApi) || !versionPattern.test(image.version) || compareVersions(image.version, '0.0.2') < 0
      || !Number.isSafeInteger(image.issued) || image.issued > Date.now() || !Number.isSafeInteger(image.expires)
      || image.expires - image.issued > 180 * 86400000
      || image.revoked.includes(image.sha256)) {
    throw new Error('请先在 Pages 发布支持地点清单预检的 WebOS 0.0.2 或更高版本。');
  }
  const raw = await read(`os-v${image.version}/WebOS-v${image.version}.pat`);
  if (Buffer.byteLength(raw) > 16 * 1024 * 1024) throw new Error('稳定镜像超过内核安装上限。');
  const pat = JSON.parse(raw);
  if (pat.channel !== channel || typeof pat.payload !== 'string' || sha256(pat.payload) !== image.sha256) {
    throw new Error('Pages 的 WebOS 镜像与签名通道不一致。');
  }
  const workflow = JSON.parse(pat.payload).modules.find(module => module.id === offer.id);
  if (workflow?.runtime !== 'workflow' || !workflow.service || workflow.hostApiVersion !== offer.requirements.hostApiVersion
      || !Array.isArray(workflow.capabilities) || workflow.capabilities.length !== offer.requirements.capabilities.length
      || !offer.requirements.capabilities.every(name => workflow.capabilities.includes(name))
      || !Array.isArray(workflow.replaces) || !workflow.replaces.includes('place-list')) {
    throw new Error('稳定镜像缺少与目录兼容的 AutoOAI 工作流。');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = name => readAppPublicKey(name, process.env[name]);
  const active = key('CORE_APP_PUBLIC_KEY_B64');
  const keys = [active];
  if (process.env.CORE_APP_PREVIOUS_PUBLIC_KEY_B64) keys.push(key('CORE_APP_PREVIOUS_PUBLIC_KEY_B64'));
  const prior = readAppCatalog(await readFile(process.env.PUBLISHED_APP_CATALOG), keys);
  const next = readAppCatalog(await readFile('dist/apps/catalog.json'), [active]);
  await checkPrecheckMigration(prior, next, key('SYSTEM_PUBLIC_KEY_B64'));
}
