import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkFiles, kernelVersion, planRelease, registerKernel } from '../scripts/scheduled-release.mjs';
import { buildBundle } from '../scripts/system/build-bundle.mjs';
import { buildAppDistribution, signAppDocument } from '../scripts/system/build-app-distribution.mjs';
import { buildDriverDistribution } from '../scripts/system/build-driver-distribution.mjs';
import { signSystem } from '../scripts/system/build-system.mjs';
import { checkChannel } from '../scripts/system/check-channel.mjs';
import { sha256 } from '../scripts/system/release-audit.mjs';

test('按北京时间选择唯一档次，月初覆盖周一，跨年和闰日正确', () => {
  for (const [created, date, kind] of [
    ['2026-12-15T19:17:00Z', '2026-12-16', 'daily'],
    ['2026-12-20T19:17:00Z', '2026-12-21', 'weekly'],
    ['2026-12-31T16:00:00Z', '2027-01-01', 'monthly'],
    ['2027-01-31T19:17:00Z', '2027-02-01', 'monthly'],
    ['2028-02-29T15:59:59Z', '2028-02-29', 'daily'],
  ]) {
    const plan = planRelease(created);
    assert.equal(plan.date, date);
    assert.equal(plan.kind, kind);
    assert.equal(plan.system, kind !== 'daily');
    assert.equal(plan.monthly, kind === 'monthly');
  }
});

test('月版保留预先指定的版本，自动递增已登记版本，禁止覆盖首次记录', () => {
  const config = { releaseWindows: {}, releaseBuildIds: {}, revokedBuildIds: [] };
  const release = { tag_name: 'v0.0.1', id: 42, draft: false, prerelease: false, published_at: '2027-01-01T00:00:00Z' };
  assert.equal(kernelVersion('0.0.1', config), '0.0.1');
  registerKernel(config, release);
  registerKernel(config, release);
  assert.equal(config.releaseWindows['0.0.1'], '2027-01-01T00:00:00.000Z');
  assert.equal(config.releaseBuildIds['0.0.1'], 'github-release-42');
  assert.equal(kernelVersion('0.0.1', config), '0.0.2');
  assert.equal(kernelVersion('1.0.0', config), '1.0.0');
  for (const patch of [{ draft: true }, { prerelease: true }, { id: 54 }, { published_at: '2027-02-01T00:00:00Z' }])
    assert.throws(() => registerKernel(config, { ...release, ...patch }), /冲突/);
  config.revokedBuildIds.push('github-release-42');
  assert.throws(() => registerKernel(config, release), /撤销/);
  config.releaseWindows['1.0.65535'] = release.published_at;
  assert.throws(() => kernelVersion('1.0.65535', config), /提高/);
  assert.throws(() => kernelVersion('1.0.2', config), /回退/);
});

test('使用临时密钥组装可安装的签名包，过滤无关文件，拦截撤销', async t => {
  const root = await mkdtemp(join(tmpdir(), 'unas-bundle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'stage');
  const dest = join(root, 'release');
  const { privateKey: key, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const opts = { key, sequence: 1, output };
  const apps = await buildAppDistribution(opts);
  const previous = await readFile(join(output, 'catalog.json'));
  await buildBundle('app', key, previous, output, dest, undefined, {});
  const expected = apps.map(app => app.tag + '.wpk');
  checkFiles(expected, await readdir(dest));
  for (const { tag, entry } of apps) assert.equal(sha256(await readFile(join(dest, tag + '.wpk'))), entry.wpkSha256);
  const body = JSON.parse(Buffer.from(JSON.parse(previous).body, 'base64'));
  body.revokedManifestDigests.push(body.apps.shift().manifestSha256);
  await assert.rejects(buildBundle('app', key, signAppDocument(body, key), output, dest, undefined, {}), /撤销/);
  const { driver, tag } = await buildDriverDistribution(opts);
  const catalog = () => readFile(join(output, 'drivers.json'));
  await buildBundle('driver', key, await catalog(), output, dest);
  expected.push(tag + '.json');
  assert.equal(sha256(await readFile(join(dest, tag + '.json'))), driver.sha256);
  await buildDriverDistribution({ ...opts, revokedDigests: [driver.sha256] });
  await assert.rejects(buildBundle('driver', key, await catalog(), output, dest), /撤销/);
  const now = Date.now();
  const { channel } = signSystem({}, key, { version: '0.0.1', sequence: 1, issued: now - 1000 });
  await buildBundle('system', key, channel, output, dest, now, {});
  const { version } = JSON.parse(await readFile('system/package.json'));
  const pat = 'WebOS-v' + version + '.pat';
  const image = JSON.parse(await readFile(join(dest, pat)));
  const metadata = checkChannel(channel, image.channel, publicKey);
  assert.equal(metadata.sequence, 2);
  assert.equal(metadata.sha256, sha256(image.payload));
  const firstPat = await readFile(join(dest, pat));
  await buildBundle('system', key, channel, output, dest, now, {});
  assert.deepEqual(await readFile(join(dest, pat)), firstPat);
  expected.push(pat);
  checkFiles(expected, await readdir(dest));
  assert.throws(() => checkFiles(expected, expected.slice(0, -1)), /不完整/);
  assert.throws(() => checkFiles(expected, [...expected, 'preview.spki']), /意外/);
});
