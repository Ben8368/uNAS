import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildPages } from '../scripts/build-pages.mjs';
import { signAppDocument } from '../scripts/system/build-app-distribution.mjs';
import { buildDriverDistribution } from '../scripts/system/build-driver-distribution.mjs';
import { signSystem } from '../scripts/system/build-system.mjs';
import { sha256 } from '../scripts/system/release-audit.mjs';

test('Pages 只镜像发行资产，稳定通道、PAT、目录与客户端下载坐标相符', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'unas-pages-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const system = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const app = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { channel, pat } = signSystem({ desktop: 'ui', services: 'services', theme: 'css', modules: [] },
    system.privateKey, { version: '1.0.0', sequence: 1 });
  const appSource = Buffer.from('console.log("fixture")');
  const manifest = signAppDocument({ type: 'app-package', schemaVersion: 1, id: 'sample', version: '1.0.0',
    minimumHostVersion: '0.3.0', entry: { file: 'app.js', size: appSource.length, sha256: sha256(appSource) } }, app.privateKey);
  const wpk = Buffer.from(JSON.stringify({ schemaVersion: 1, manifestText: String(manifest), source: String(appSource) }));
  const catalog = signAppDocument({ type: 'app-catalog', schemaVersion: 1, sequence: 1, revokedManifestDigests: [],
    issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(),
    apps: [{ id: 'sample', version: '1.0.0', manifestSha256: sha256(manifest), wpkSha256: sha256(wpk) }] }, app.privateKey);
  const data = new Map();
  const releases = [];
  function release(tag, files, prerelease = false) {
    releases.push({ tag_name: tag, prerelease, draft: false, assets: Object.entries(files).map(([name, value]) => {
      const bytes = Buffer.from(value);
      data.set(tag + '/' + name, bytes);
      return { name, size: bytes.length, digest: 'sha256:' + sha256(bytes), state: 'uploaded' };
    }) });
  }
  release('os-stable', { 'channel.json': channel }, true);
  release('os-v1.0.0', { 'WebOS-v1.0.0.pat': pat, 'source.tsx': 'private' });
  release('v1.0.0', { 'WebKernel-v1.0.0.zip': 'zip', 'WebKernel-v1.0.0.zip.sig': 'sig' });
  release('core-v1.0.0', { 'core.wasm': 'wasm', 'runtime-manifest.json': '{}', 'runtime-manifest.sig': 'sig' });
  release('app-sample-v1.0.0', { 'app.js': appSource, 'app-manifest.json': manifest, 'sample.wpk': wpk, 'secret.json': 'private' }, true);
  release('apps-stable', { 'catalog.json': catalog }, true);
  const output = join(dir, 'pages');
  const options = { output, releases, read: (tag, name) => data.get(tag + '/' + name),
    config: Buffer.from('{"latestCoreVersion":"1.0.0"}'), catalog: '不使用的历史目录',
    appKeys: [app.publicKey], systemKey: system.publicKey };
  await buildPages(options);
  const read = (file) => readFile(join(output, file));
  assert.deepEqual(await read('registry/catalog.json'), catalog);
  assert.deepEqual(await read('releases/download/os-v1.0.0/WebOS-v1.0.0.pat'), pat);
  assert.deepEqual(await read('releases/download/app-sample-v1.0.0/sample.wpk'), wpk);
  assert.equal(String(await read('releases/download/v1.0.0/core.wasm')), 'wasm');
  assert.match(String(await read('index.html')), /id="kernel-v1\.0\.0"/);
  await assert.rejects(read('releases/download/os-v1.0.0/source.tsx'), { code: 'ENOENT' });
  await assert.rejects(read('releases/download/app-sample-v1.0.0/secret.json'), { code: 'ENOENT' });

  data.set('os-v1.0.0/WebOS-v1.0.0.pat', Buffer.alloc(pat.length));
  await assert.rejects(buildPages({ ...options, output: join(dir, 'invalid') }), /摘要不匹配/);
});

test('日期发布跳过未完成和过期历史目录，校验当前资产并保留旧下载坐标', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'unas-date-pages-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const tag = '2027-01-13';
  const { channel, pat } = signSystem({ modules: [] }, privateKey, { version: '1.0.0', sequence: 2, releaseTag: tag });
  const source = 'console.log("fixture")';
  const manifest = signAppDocument({ type: 'app-package', schemaVersion: 1, id: 'sample', version: '1.0.0',
    minimumHostVersion: '0.3.0', entry: { file: 'app.js', size: source.length, sha256: sha256(source) } }, privateKey);
  const wpk = Buffer.from(JSON.stringify({ schemaVersion: 1, manifestText: String(manifest), source }));
  const catalog = signAppDocument({ type: 'app-catalog', schemaVersion: 1, sequence: 2, revokedManifestDigests: [],
    issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(),
    apps: [{ id: 'sample', version: '1.0.0', manifestSha256: sha256(manifest), wpkSha256: sha256(wpk), releaseTag: tag }] }, privateKey);
  const driverDir = join(dir, 'driver');
  const { tag: driverTag } = await buildDriverDistribution({ key: privateKey, sequence: 2, output: driverDir, releaseTag: tag });
  const [driverCatalog, driver] = await Promise.all([
    readFile(join(driverDir, 'drivers.json')), readFile(join(driverDir, driverTag, 'driver.json')),
  ]);
  const data = new Map();
  function release(releaseTag, files) {
    return { tag_name: releaseTag, draft: false, prerelease: false, assets: Object.entries(files).map(([name, value]) => {
      const bytes = Buffer.from(value);
      data.set(releaseTag + '/' + name, bytes);
      return { name, size: bytes.length, digest: 'sha256:' + sha256(bytes), state: 'uploaded' };
    }) };
  }
  const patchName = 'from-' + 'a'.repeat(64) + '.patch';
  const current = release(tag, { 'release-ready.json': '{}', 'catalog.json': catalog,
    'sample.wpk': wpk, 'drivers.json': driverCatalog, [driverTag + '.json']: driver,
    'channel.json': channel, 'WebOS-v1.0.0.pat': pat, [patchName]: 'patch' });
  const releases = [current,
    release('core-v1.0.0', { 'core.wasm': 'wasm', 'runtime-manifest.json': '{}', 'runtime-manifest.sig': 'sig' }),
    release('2027-01-06', { 'release-ready.json': '{}', 'channel.json': 'expired', 'catalog.json': 'old key' }),
    release('2027-01-14', { 'catalog.json': 'partial' }),
  ];
  const output = join(dir, 'pages');
  const options = { output, releases, read: (tag, name) => data.get(tag + '/' + name),
    config: Buffer.from('{"latestCoreVersion":"1.0.0"}'), appKeys: [publicKey], systemKey: publicKey, driverKey: publicKey };
  await buildPages(options);
  assert.deepEqual(await readFile(join(output, 'registry/catalog.json')), catalog);
  assert.deepEqual(await readFile(join(output, 'releases/download/app-sample-v1.0.0/sample.wpk')), wpk);
  assert.deepEqual(await readFile(join(output, 'releases/download', driverTag, 'driver.json')), driver);
  assert.deepEqual(await readFile(join(output, 'releases/download/os-v1.0.0/WebOS-v1.0.0.pat')), pat);
  assert.equal(await readFile(join(output, 'releases/download', tag, patchName), 'utf8'), 'patch');
  current.assets = current.assets.filter(asset => asset.name !== driverTag + '.json');
  await assert.rejects(buildPages({ ...options, output: join(dir, 'invalid') }), /缺失/);
});
