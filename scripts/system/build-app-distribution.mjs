import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertReleasePublicKey, reportRelease, sha256 as digest } from './release-audit.mjs';

import { discoverApps } from './manifests.mjs';
import { supportedHosts, validRequirements, validView } from './app-compatibility.mjs';

const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const maxLifetime = 30 * 24 * 60 * 60 * 1000;

function validRevocations(digests) {
  return Array.isArray(digests) && digests.length <= 256
    && new Set(digests).size === digests.length && digests.every(isDigest);
}

export function readAppPublicKey(name, encoded) {
  const key = createPublicKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'rsa' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== encoded) {
    throw new Error(`${name} must contain a canonical RSA SPKI public key.`);
  }
  return key;
}

export function signAppDocument(document, key) {
  if (key.asymmetricKeyType !== 'rsa') throw new Error('An RSA app signing key is required.');
  const body = Buffer.from(JSON.stringify(document));
  return Buffer.from(`${JSON.stringify({
    keyId: 'core-app-v1',
    body: body.toString('base64'),
    signature: sign('RSA-SHA256', body, key).toString('base64'),
  })}\n`);
}

async function buildPackage(meta, key, publishedApps, revokedManifestDigests, releaseTag) {
  const { id, runtime, capabilities, dependencies: appDependencies, hostApiVersion, entry: file } = meta;
  const entryBytes = await readFile(join(meta.folder, file));
  const sdk = meta.sdk === 3 ? 'syscall.js' : meta.sdk === 2 ? 'app.js' : 'sandbox.js';
  let source = hostApiVersion === 3
    ? Buffer.concat([await readFile(new URL('../../sdk/' + sdk, import.meta.url)), Buffer.from('\n'), entryBytes])
    : entryBytes;
  if (runtime === 'javascript') {
    const { transform } = await import('esbuild');
    source = Buffer.from((await transform(source, { format:'iife', target:'chrome120', minify:true, legalComments:'none', charset:'utf8' })).code);
  }
  if (!source.length || source.length > 64 * 1024) throw new Error(`Invalid entry size for ${id}.`);
  const fields = {
    type: 'app-package', schemaVersion: 1, id, version: meta.version,
    minimumHostVersion: meta.minimumHostVersion, hostApiVersion, runtime,
    capabilities,
  };
  const entryAsset = { file, size: source.length, sha256: digest(source) };
  const previous = publishedApps.find(app => app.id === id && app.version === meta.version);
  const withDependencies = () => signAppDocument({ ...fields, dependencies: appDependencies, entry: entryAsset }, key);
  let manifest = appDependencies.length
    ? withDependencies()
    : signAppDocument({ ...fields, entry: entryAsset }, key);
  // 显式空依赖的旧包撤销后不再出现在 apps 中，仍需按撤销摘要保留原始字节。
  const knownDigests = previous ? [previous.manifestSha256] : revokedManifestDigests;
  if (!appDependencies.length && knownDigests.length && !knownDigests.includes(digest(manifest))) {
    const explicit = withDependencies();
    if (knownDigests.includes(digest(explicit))) manifest = explicit;
  }
  const manifestSha256 = digest(manifest);
  if (previous && previous.manifestSha256 !== manifestSha256) {
    throw new Error(`Published app ${id} v${meta.version} cannot change bytes. Increase its version.`);
  }
  const tag = `app-${id}-v${meta.version}`;
  // 预检信息随目录签名，续期不改变已发布的应用包字节。
  const requirements = {
    minimumHostVersion: meta.minimumHostVersion, runtime, hostApiVersion, capabilities,
    hosts: supportedHosts(runtime, capabilities),
  };
  const entry = { id, version: meta.version, title: meta.title, description: meta.description, manifestSha256, requirements,
    ...(releaseTag && { releaseTag, assetName: `${id}.wpk` }),
    ...(meta.view && { view: meta.view }), ...(meta.controls && { controls: meta.controls }) };
  return { tag, entry, file, source, manifest };
}

async function buildDistribution({
  key, sequence, now = Date.now(), revokedManifestDigests = [], previousCatalogSha256 = null, output, releaseTag,
}, selected, publishedApps = [], includeWorkspace = false) {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('A positive catalog sequence is required.');
  if (!validRevocations(revokedManifestDigests)) throw new Error('Invalid revoked manifest digests.');
  if (previousCatalogSha256 !== null && !isDigest(previousCatalogSha256)) throw new Error('Invalid previous app catalog digest.');
  const packages = await Promise.all(selected.map(pkg => buildPackage(pkg, key, publishedApps, revokedManifestDigests, releaseTag)));
  const bundles = await Promise.all(packages.map(async ({ tag, entry, file, source, manifest }) => {
    const assets = join(output, tag);
    const wpk = Buffer.from(JSON.stringify({ schemaVersion:1, manifestText:manifest.toString('utf8'), source:source.toString('utf8') }));
    if (wpk.length > 160 * 1024) throw new Error('WPK 超出大小限制。');
    entry.wpkSha256 = digest(wpk);
    await mkdir(assets, { recursive: true });
    await Promise.all([
      writeFile(join(assets, entry.id + '.wpk'), wpk),
      writeFile(join(assets, file), source),
      writeFile(join(assets, 'app-manifest.json'), manifest),
    ]);
    return { tag, entry };
  }));
  const apps = bundles.map(bundle => bundle.entry).filter(entry => !revokedManifestDigests.includes(entry.manifestSha256));
  const workspace = {
    kernelApi: 1, osApi: 1, title: 'uNAS',
    apps: apps.filter(entry => entry.requirements.runtime === 'javascript' && entry.requirements.hosts.includes('standalone')).map(entry => entry.id),
    workflows: apps.filter(entry => entry.requirements.runtime !== 'javascript' && entry.requirements.hosts.includes('standalone')).map(entry => entry.id),
  };
  const catalog = signAppDocument({
    ...(includeWorkspace && { workspace }),
    type: 'app-catalog', schemaVersion: 1, sequence,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + maxLifetime).toISOString(),
    previousCatalogSha256, apps, revokedManifestDigests,
  }, key);
  if (catalog.length > 256 * 1024) throw new Error('签名应用目录超过宿主的 256 KiB 限制。');
  await writeFile(join(output, 'catalog.json'), catalog);
  return bundles;
}

export async function buildAppDistribution(options, publishedApps) {
  return buildDistribution(options, await discoverApps(), publishedApps, true);
}

export async function buildSampleDistribution(options) {
  const [{ tag, entry }] = await buildDistribution(options, (await discoverApps()).filter(mod => mod.id === 'sandbox-sample'));
  return { tag, manifestSha256: entry.manifestSha256 };
}

export function readAppCatalog(text, publicKeys) {
  if (text === undefined) return { sequence: 0, apps: [], revokedManifestDigests: [] };
  const envelope = JSON.parse(text);
  const body = Buffer.from(envelope.body, 'base64');
  const signature = Buffer.from(envelope.signature, 'base64');
  if (envelope.keyId !== 'core-app-v1'
    || !publicKeys.some(key => verify('RSA-SHA256', body, key, signature))) {
    throw new Error('The app catalog signature does not match a trusted app key.');
  }
  const prior = JSON.parse(body);
  if (prior.type !== 'app-catalog' || prior.schemaVersion !== 1 || !Number.isSafeInteger(prior.sequence) || prior.sequence < 1
    || !Array.isArray(prior.apps) || !validRevocations(prior.revokedManifestDigests)) {
    throw new Error('The app catalog has an invalid schema.');
  }
  return prior;
}

export function assertAppCatalogUpdate(previous, next, activeKey, previousKey) {
  if (next === undefined) throw new Error('The published app catalog cannot be removed.');
  const prior = readAppCatalog(previous, previousKey ? [activeKey, previousKey] : [activeKey]);
  const candidate = readAppCatalog(next, [activeKey]);
  if (Buffer.byteLength(next) > 256 * 1024 || candidate.apps.length > 128
    || new Set(candidate.apps.map(app => app?.id)).size !== candidate.apps.length
    || candidate.apps.some(app => app?.requirements !== undefined && !validRequirements(app.requirements))) {
    throw new Error('应用目录大小、条目或兼容性声明无效。');
  }
  if (candidate.apps.some(app => !validView(app?.view, app?.requirements?.capabilities, app?.controls))) throw new Error('签名界面描述无效。');
  if (!(candidate.sequence > prior.sequence)) throw new Error('The new catalog sequence must exceed the published sequence.');
  if (prior.revokedManifestDigests.some(digest => !candidate.revokedManifestDigests.includes(digest))) {
    throw new Error('The new app catalog must retain all published revocations. Sign it again.');
  }
  if (candidate.apps.some(app => !isDigest(app?.manifestSha256) || app.wpkSha256 !== undefined && !isDigest(app.wpkSha256) || candidate.revokedManifestDigests.includes(app.manifestSha256))) {
    throw new Error('The new app catalog contains an invalid or revoked manifest.');
  }
  if (candidate.apps.some(app => app.releaseTag !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(app.releaseTag)
    || app.assetName !== undefined && app.assetName !== `${app.id}.wpk`)) {
    throw new Error('The new app catalog contains an invalid release coordinate.');
  }
  const { workspace } = candidate;
  if (workspace !== undefined) {
    const validGroup = (list, types) => Array.isArray(list) && list.length <= candidate.apps.length
      && new Set(list).size === list.length && list.every(id => candidate.apps.some(entry => entry.id === id
        && (!entry.requirements || entry.requirements.hosts.includes('standalone') && types.includes(entry.requirements.runtime))));
    if (workspace?.kernelApi !== 1 || workspace.osApi !== 1 || typeof workspace.title !== 'string'
      || !workspace.title.trim() || workspace.title.length > 80 || !Array.isArray(workspace.apps)
      || !validGroup(workspace.apps, ['javascript'])
      || workspace.workflows !== undefined && (!validGroup(workspace.workflows, ['workflow', 'site-adapter'])
        || workspace.workflows.some(id => workspace.apps.includes(id)))) throw new Error('工作台入口或 API 版本无效。');
  }
  if (candidate.previousCatalogSha256 !== (previous === undefined ? null : digest(previous))) {
    throw new Error('The published app catalog changed after signing. Sign it again from current main.');
  }
}

export async function buildNextAppDistribution(options, published, previousPublicKey) {
  const active = createPublicKey(options.key);
  const prior = readAppCatalog(published, previousPublicKey ? [active, previousPublicKey] : [active]);
  if (!(options.sequence > prior.sequence)) throw new Error('The new catalog sequence must exceed the published sequence.');
  const requested = options.revokedManifestDigests ?? [];
  if (!Array.isArray(requested)) throw new Error('A JSON list of revoked manifest digests is required.');
  return buildAppDistribution({
    ...options, previousCatalogSha256: published === undefined ? null : digest(published),
    revokedManifestDigests: [...new Set([...prior.revokedManifestDigests, ...requested])],
  }, prior.apps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const encodedKey = process.env.CORE_APP_SIGNING_PRIVATE_KEY_B64;
  if (!encodedKey) throw new Error('CORE_APP_SIGNING_PRIVATE_KEY_B64 is required.');
  const key = createPrivateKey(Buffer.from(encodedKey, 'base64'));
  const publicKey = createPublicKey(key);
  if (process.argv.includes('--release')) assertReleasePublicKey(publicKey, 'CORE_APP_PUBLIC_KEY_B64');
  const encodedPrevious = process.env.CORE_APP_PREVIOUS_PUBLIC_KEY_B64;
  const previous = encodedPrevious ? readAppPublicKey('CORE_APP_PREVIOUS_PUBLIC_KEY_B64', encodedPrevious) : undefined;
  const baseline = process.env.PUBLISHED_APP_CATALOG;
  let published;
  if (baseline) {
    const bytes = await readFile(baseline);
    if (bytes.length) published = bytes;
  }
  if (!published) published = await readFile(new URL('../../registry/catalog.json', import.meta.url)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  const sequence = process.env.RELEASE_TAG && process.env.APP_CATALOG_SEQUENCE === undefined
    ? readAppCatalog(published, previous ? [publicKey, previous] : [publicKey]).sequence + 1
    : Number(process.env.APP_CATALOG_SEQUENCE);
  const bundles = await buildNextAppDistribution({
    key, sequence, now: process.env.BUNDLE_ISSUED_AT ? Date.parse(process.env.BUNDLE_ISSUED_AT) : undefined,
    releaseTag: process.env.RELEASE_TAG,
    revokedManifestDigests: JSON.parse(process.env.APP_CATALOG_REVOKED_DIGESTS || '[]'), output: 'dist/apps',
  }, published, previous);
  await reportRelease({
    kind: '签名应用目录', key: publicKey, sequence,
    catalogSha256: digest(await readFile('dist/apps/catalog.json')),
    packages: bundles.map(({ tag, entry }) => ({ tag, manifestSha256: entry.manifestSha256 })),
  });
}
