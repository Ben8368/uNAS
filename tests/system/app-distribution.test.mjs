import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { assertAppCatalogAvailability, assertAppCatalogCurrent, assertAppReleaseAssets } from '../../scripts/system/app-release-health.mjs';
import { assertAppCatalogUpdate, buildAppDistribution, buildNextAppDistribution, buildSampleDistribution, signAppDocument } from '../../scripts/system/build-app-distribution.mjs';
import { sha256 } from '../../scripts/system/release-audit.mjs';
import { compileSystem, signSystem } from '../../scripts/system/build-system.mjs';
import { checkPrecheckMigration } from '../../scripts/system/check-precheck-migration.mjs';

const readBody = bytes => JSON.parse(Buffer.from(JSON.parse(bytes).body, 'base64'));

test('撤下旧预检入口前须能下载已签名且由 AutoOAI 承接预检的稳定镜像', async t => {
  const output = await mkdtemp(join(tmpdir(), 'unas-precheck-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await buildAppDistribution({ key: privateKey, sequence: 2, output });
  const next = readBody(await readFile(join(output, 'catalog.json')));
  const prior = { apps: [{ id: 'place-list' }] };
  const { version } = JSON.parse(await readFile('system/package.json'));
  const system = await compileSystem();
  const sign = (payload, tag = version) => signSystem(payload, privateKey, { version: tag, sequence: 1 });
  const stable = sign(system);
  const check = ({ channel, pat }) => checkPrecheckMigration(prior, next, publicKey, path => {
    if (path === 'os-stable/channel.json') return channel;
    assert.equal(path, `os-v${version}/WebOS-v${version}.pat`);
    return String(pat);
  });
  await check(stable);
  const future = signSystem(system, privateKey, { version, sequence: 2, issued: Date.now() + 60000 });
  await assert.rejects(check(future), /请先在 Pages 发布/);
  await assert.rejects(check(sign(system, '0.0.1')), /WebOS 0\.0\.2/);
  await assert.rejects(check({ ...stable, channel: stable.channel.replace('system-v1', 'other') }), /签名无效/);
  await assert.rejects(check({ ...stable, pat: JSON.stringify({ channel: stable.channel, payload: '{}' }) }), /不一致/);
  const workflow = system.modules.find(module => module.id === 'location-check');
  await assert.rejects(check(sign({ modules: [{ ...workflow, capabilities: [] }] })), /缺少与目录兼容的 AutoOAI/);
  delete workflow.replaces;
  await assert.rejects(check(sign(system)), /缺少与目录兼容的 AutoOAI/);
  const noRead = () => assert.fail('无迁移时不应下载镜像');
  await checkPrecheckMigration(prior, prior, publicKey, noRead);
  await checkPrecheckMigration(next, next, publicKey, noRead);
  await assert.rejects(checkPrecheckMigration(prior, { apps: [] }, publicKey, noRead), /必须提供可用的 AutoOAI/);
});

test('signed catalog binds the versioned app assets and omits a revoked version', async t => {
  const root = await mkdtemp(join(tmpdir(), 'core-app-signing-'));
  t.after(async () => {
    assert.equal(dirname(root), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
  });
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  function document(bytes) {
    const envelope = JSON.parse(bytes);
    const body = Buffer.from(envelope.body, 'base64');
    assert.equal(envelope.keyId, 'core-app-v1');
    assert.ok(verify('RSA-SHA256', body, publicKey, Buffer.from(envelope.signature, 'base64')));
    return JSON.parse(body);
  }
  const options = { key: privateKey, sequence: 1, now: Date.parse('2026-01-01T00:00:00.000Z'), output: root };
  const { tag, manifestSha256 } = await buildSampleDistribution(options);
  const catalogFile = join(root, 'catalog.json');
  const packageFile = join(root, tag, 'app-manifest.json');
  const [index, manifest, source] = await Promise.all([readFile(catalogFile), readFile(packageFile), readFile(join(root, tag, 'app.js'))]);
  const catalog = document(index);
  const pkg = document(manifest);
  assert.equal(catalog.type, 'app-catalog');
  assert.equal(catalog.sequence, 1);
  assert.equal(catalog.apps[0].manifestSha256, hash(manifest));
  assert.equal(catalog.apps[0].title, '安全中心');
  assert.equal(pkg.version, catalog.apps[0].version);
  assert.equal(pkg.type, 'app-package');
  assert.equal(pkg.runtime, 'javascript');
  assert.equal(pkg.id, 'sandbox-sample');
  assert.equal(pkg.version, '0.0.1');
  assert.equal(pkg.hostApiVersion, 3);
  assert.deepEqual(pkg.capabilities, ['host.capabilities', 'sample.records']);
  assert.equal(Object.hasOwn(pkg, 'dependencies'), false);
  assert.doesNotMatch(source.toString(), /function runAutoOaiApp/);
  assert.deepEqual(pkg.entry, { file: 'app.js', size: source.length, sha256: hash(source) });

  await buildSampleDistribution({ ...options, sequence: 2, revokedManifestDigests: [manifestSha256] });
  assert.deepEqual(await readFile(packageFile), manifest);
  const revoked = document(await readFile(catalogFile));
  assert.equal(revoked.sequence, 2);
  assert.deepEqual(revoked.apps, []);
  assert.deepEqual(revoked.revokedManifestDigests, [manifestSha256]);
  await assert.rejects(buildSampleDistribution({ ...options, sequence: 0 }), /sequence/);

  const bundles = await buildAppDistribution({ ...options, sequence: 3, revokedManifestDigests: [] });
  const versions = new Map([['location-check', '0.0.4'], ['doubao-adapter', '0.0.4'], ['xhs-adapter', '0.0.2']]);
  const minimumHostVersions = new Map([['location-check', '0.0.4'], ['doubao-adapter', '0.0.4'], ['xhs-adapter', '0.0.4']]);
  assert.ok(bundles.every(({ entry }) => entry.version === (versions.get(entry.id) ?? '0.0.1')
    && entry.requirements.minimumHostVersion === (minimumHostVersions.get(entry.id) ?? '0.0.1')));
  assert.deepEqual(bundles.map(bundle => bundle.entry.id), ['creative-image', 'doubao-adapter', 'fetcher', 'location-check', 'sandbox-sample', 'tec-creative', 'workspace-settings', 'xhs-adapter']);
  assert.deepEqual(document(await readFile(catalogFile)).workspace,
    { kernelApi: 1, osApi: 1, title: 'uNAS', apps: ['sandbox-sample'],
      workflows: ['creative-image', 'doubao-adapter', 'location-check', 'tec-creative', 'xhs-adapter'] });
  const byId = new Map(bundles.map(bundle => [bundle.entry.id, bundle]));
  assert.deepEqual(byId.get('location-check').entry.requirements.hosts, ['full', 'standalone']);
  const location = byId.get('location-check');
  const securityCenter = byId.get('sandbox-sample');
  assert.deepEqual(document(await readFile(catalogFile)).apps, bundles.map(bundle => bundle.entry));
  assert.equal(securityCenter.entry.title, '安全中心');
  const sdkSource = await readFile(join(root, securityCenter.tag, 'app.js'));
  const sdkPackage = document(await readFile(join(root, securityCenter.tag, 'app-manifest.json')));
  const wpk = await readFile(join(root, securityCenter.tag, 'sandbox-sample.wpk'));
  const { source: packedSource, manifestText } = JSON.parse(wpk);
  assert.equal(hash(wpk), securityCenter.entry.wpkSha256);
  assert.equal(packedSource, sdkSource.toString());
  assert.equal(hash(manifestText), securityCenter.entry.manifestSha256);
  assert.deepEqual(securityCenter.entry.requirements, { minimumHostVersion: '0.0.1', runtime: 'javascript',
    hostApiVersion: 3, capabilities: ['host.capabilities', 'sample.records'], hosts: ['full', 'standalone'] });
  assert.equal(sdkPackage.minimumHostVersion, '0.0.1');
  assert.equal(sdkPackage.hostApiVersion, 3);
  assert.deepEqual(sdkPackage.capabilities, ['host.capabilities', 'sample.records']);
  assert.equal(sdkPackage.entry.sha256, hash(sdkSource));
  assert.doesNotMatch(sdkSource.toString(), /function runAutoOaiApp/);
  const locationPath = join(root, location.tag);
  const locationManifest = await readFile(join(locationPath, 'app-manifest.json'));
  const locationSource = await readFile(join(locationPath, 'location-check.json'));
  assert.equal(location.entry.manifestSha256, hash(locationManifest));
  const signedLocation = document(locationManifest);
  assert.equal(signedLocation.id, 'location-check');
  assert.equal(signedLocation.hostApiVersion, 2);
  assert.equal(signedLocation.runtime, 'workflow');
  assert.deepEqual(signedLocation.capabilities, ['location.check']);
  assert.equal(Object.hasOwn(signedLocation, 'dependencies'), false);
  assert.deepEqual(signedLocation.entry, { file: 'location-check.json', size: locationSource.length, sha256: hash(locationSource) });
  assert.equal(JSON.parse(locationSource).workflow.recover, 'collect-reply');

  for (const [id, site, operation] of [
    ['doubao-adapter', 'doubao', 'site-adapter.json'],
    ['xhs-adapter', 'xhs', 'site-adapter.json'],
  ]) {
    const bundle = byId.get(id);
    const source = await readFile(join(root, bundle.tag, operation));
    const manifest = document(await readFile(join(root, bundle.tag, 'app-manifest.json')));
    assert.equal(manifest.runtime, 'site-adapter');
    assert.equal(manifest.hostApiVersion, 5);
    assert.deepEqual(manifest.capabilities, []);
    assert.equal(JSON.parse(source).site, site);
    assert.equal(manifest.entry.sha256, hash(source));
  }
});

test('renewing a catalog preserves packages both with and without an explicit empty dependency list', async t => {
  const output = await mkdtemp(join(tmpdir(), 'core-app-dependencies-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const { privateKey: key, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const options = { key, output, sequence: 1 };
  const bundles = await buildAppDistribution(options);
  const path = tag => join(output, tag, 'app-manifest.json');
  const catalog = readBody(await readFile(join(output, 'catalog.json')));
  const fetcher = bundles.find(bundle => bundle.entry.id === 'fetcher');
  const securityCenter = bundles.find(bundle => bundle.entry.id === 'sandbox-sample');
  const { entry, ...fields } = readBody(await readFile(path(fetcher.tag)));
  const explicit = signAppDocument({ ...fields, dependencies: [], entry }, key);
  const implicit = await readFile(path(securityCenter.tag));
  const original = catalog.apps.find(app => app.id === 'fetcher');
  original.manifestSha256 = sha256(explicit);
  const previous = signAppDocument(catalog, key);

  await buildNextAppDistribution({ ...options, sequence: 2 }, previous);
  assert.deepEqual(await readFile(path(fetcher.tag)), explicit);
  assert.deepEqual(await readFile(path(securityCenter.tag)), implicit);
  let published = await readFile(join(output, 'catalog.json'));
  assertAppCatalogUpdate(previous, published, publicKey);

  for (const sequence of [3, 4]) {
    const revokedManifestDigests = sequence === 3 ? [original.manifestSha256] : [];
    await buildNextAppDistribution({ ...options, sequence, revokedManifestDigests }, published);
    const renewed = await readFile(join(output, 'catalog.json'));
    assertAppCatalogUpdate(published, renewed, publicKey);
    assert.deepEqual(await readFile(path(fetcher.tag)), explicit);
    assert.deepEqual(readBody(renewed).revokedManifestDigests, [original.manifestSha256]);
    assert.equal(readBody(renewed).apps.some(app => app.id === 'fetcher'), false);
    published = renewed;
  }

  original.manifestSha256 = '0'.repeat(64);
  await assert.rejects(buildNextAppDistribution({ ...options, sequence: 3 }, signAppDocument(catalog, key)), /cannot change bytes/);
});

test('release checks use the signed entry name and digest and detect absent or incompatible dependencies', () => {
  const { privateKey: key } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const now = Date.parse('2026-12-14T12:00:00Z');
  const catalog = {
    issuedAt: '2026-12-14T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z',
    apps: [], revokedManifestDigests: [],
  };
  const releases = [];
  const manifests = new Map();
  const asset = (name, content) => ({ name, state: 'uploaded', size: content.length, digest: `sha256:${sha256(content)}` });
  const add = (id, version, file, minimumHostVersion = '0.2.3') => {
    const content = Buffer.from('{}');
    const entry = { file, size: content.length, sha256: sha256(content) };
    const pkg = { type: 'app-package', schemaVersion: 1, id, version, minimumHostVersion, entry };
    const tag = `app-${id}-v${version}`;
    const manifest = signAppDocument(pkg, key);
    catalog.apps.push({ id, version, manifestSha256: sha256(manifest) });
    manifests.set(tag, manifest);
    const release = { tag_name: tag, draft: false, prerelease: true, assets: [asset('app-manifest.json', manifest), asset(file, content)] };
    releases.push(release);
    return release;
  };
  const dependencies = [{ id: 'example', minimumHostVersion: '0.2.3', legacyBefore: '2.0.0', dependencies: ['adapter'] }];
  const verifyAssets = () => assertAppReleaseAssets(catalog, releases, tag => manifests.get(tag));
  const available = (modules = dependencies) => assertAppCatalogAvailability(catalog, verifyAssets(), modules, '0.2.3');
  assert.doesNotThrow(() => assertAppCatalogCurrent(catalog, now));
  assert.throws(() => assertAppCatalogCurrent(catalog, Date.parse(catalog.expiresAt)), /到期/);
  const workflow = add('example', '1.0.0', 'custom-workflow.json');
  const binary = workflow.assets.pop();
  assert.throws(verifyAssets, /custom-workflow\.json/);
  workflow.assets.push({ ...binary, digest: 'sha256:' + '0'.repeat(64) });
  assert.throws(verifyAssets, /SHA-256/);
  workflow.assets[1] = binary;
  assert.throws(available, /example v2\.0\.0.*adapter/);
  catalog.apps.pop();
  add('example', '2.0.0', 'custom-workflow.json');
  add('adapter', '1.0.0', 'site-adapter.json', '0.3.0');
  assert.throws(available, /缺少 adapter/);
  assert.doesNotThrow(() => available([]));
  catalog.apps.pop();
  add('adapter', '1.1.0', 'site-adapter.json');
  assert.doesNotThrow(available);
  catalog.apps[0].requirements = { minimumHostVersion: '0.2.5' };
  assert.throws(verifyAssets, /目录兼容性声明/);
  delete catalog.apps[0].requirements;
  catalog.revokedManifestDigests.push(catalog.apps.at(-1).manifestSha256);
  assert.throws(available, /缺少 adapter/);
});

test('app key rotation verifies the prior catalog, carries revocations forward and requires new package versions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'core-app-rotation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const old = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const next = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const unrelated = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const firstRevocation = '1'.repeat(64);
  const secondRevocation = '2'.repeat(64);
  const original = join(root, 'original');
  await buildAppDistribution({ key: old.privateKey, sequence: 4, output: original, revokedManifestDigests: [firstRevocation] });
  const published = await readFile(join(original, 'catalog.json'));
  const options = { key: next.privateKey, sequence: 5, output: join(root, 'reused') };

  await assert.rejects(buildNextAppDistribution(options, published), /signature/);
  await assert.rejects(buildNextAppDistribution(options, published, unrelated.publicKey), /signature/);
  await assert.rejects(buildNextAppDistribution(options, published, old.publicKey), /Increase its version/);

  const prior = JSON.parse(Buffer.from(JSON.parse(published).body, 'base64'));
  const legacyVersions = signAppDocument({ ...prior, apps: prior.apps.map(app => ({ ...app, version: '1.0.0' })) }, old.privateKey);
  await assert.rejects(buildNextAppDistribution({ ...options, sequence: 4 }, legacyVersions, old.publicKey), /exceed the published sequence/);
  const output = join(root, 'rotated');
  await buildNextAppDistribution({ ...options, output, revokedManifestDigests: [secondRevocation] }, legacyVersions, old.publicKey);
  const signed = JSON.parse(await readFile(join(output, 'catalog.json')));
  const body = Buffer.from(signed.body, 'base64');
  const signature = Buffer.from(signed.signature, 'base64');
  assert.ok(verify('RSA-SHA256', body, next.publicKey, signature));
  assert.equal(verify('RSA-SHA256', body, old.publicKey, signature), false);
  const catalog = JSON.parse(body);
  assert.equal(catalog.sequence, 5);
  assert.deepEqual(catalog.revokedManifestDigests, [firstRevocation, secondRevocation]);
  assert.equal(catalog.apps.length, prior.apps.length);
  const rotated = await readFile(join(output, 'catalog.json'));
  assertAppCatalogUpdate(legacyVersions, rotated, next.publicKey, old.publicKey);
  assert.throws(() => assertAppCatalogUpdate(legacyVersions, rotated, next.publicKey), /signature/);
  const signedByOld = signAppDocument(catalog, old.privateKey);
  assert.throws(() => assertAppCatalogUpdate(legacyVersions, signedByOld, next.publicKey, old.publicKey), /signature/);
  await buildNextAppDistribution({ ...options, sequence: 6, output }, rotated);
});

test('app catalog publication rejects stale signed catalogs and preserves all published revocations', async t => {
  const output = await mkdtemp(join(tmpdir(), 'core-app-publish-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const catalogFile = join(output, 'catalog.json');
  async function build(sequence, published, revokedManifestDigests) {
    await buildNextAppDistribution({ key: privateKey, sequence, output, revokedManifestDigests }, published);
    return readFile(catalogFile);
  }

  const first = await build(1, undefined);
  assertAppCatalogUpdate(undefined, first, publicKey);
  const firstDocument = readBody(first);
  assert.equal(firstDocument.previousCatalogSha256, null);
  const inputCatalog = structuredClone(firstDocument);
  const inputApp = inputCatalog.apps.find(app => app.id === 'sandbox-sample');
  inputApp.requirements.capabilities = ['input.text'];
  inputApp.view = { version: 1, placeholder: '输入文本', rows: 6 };
  assertAppCatalogUpdate(undefined, signAppDocument(inputCatalog, privateKey), publicKey);
  inputApp.view.rows = 0;
  assert.throws(() => assertAppCatalogUpdate(undefined, signAppDocument(inputCatalog, privateKey), publicKey), /界面描述/);
  for (const patch of [{ kernelApi: 2 }, { osApi: 2 }, { apps: ['missing'] }, { apps: ['location-check'] },
    { workflows: ['sandbox-sample'] }, { workflows: ['fetcher'] }, { apps: ['sandbox-sample', 'sandbox-sample'] }]) {
    const invalid = signAppDocument({ ...firstDocument, workspace: { ...firstDocument.workspace, ...patch } }, privateKey);
    assert.throws(() => assertAppCatalogUpdate(undefined, invalid, publicKey), /工作台入口/);
  }
  for (const patch of [{ hosts: [] }, { hosts: ['full', 'full'] }, { capabilities: ['system.displays'] },
    { minimumHostVersion: '0.2.4', capabilities: ['input.text'] }, { hostApiVersion: 0 }, { capabilities: ['input.text', 'input.text'] }]) {
    const invalid = structuredClone(firstDocument);
    Object.assign(invalid.apps.find(app => app.id === 'sandbox-sample').requirements, patch);
    assert.throws(() => assertAppCatalogUpdate(undefined, signAppDocument(invalid, privateKey), publicKey), /兼容性声明/);
  }
  for (const entry of firstDocument.apps) {
    delete entry.requirements;
    delete entry.view;
    delete entry.controls;
  }
  assertAppCatalogUpdate(undefined, signAppDocument(firstDocument, privateKey), publicKey);
  delete firstDocument.previousCatalogSha256;
  const legacy = signAppDocument(firstDocument, privateKey);
  const revoked = firstDocument.apps[0].manifestSha256;
  const emergency = await build(2, legacy, [revoked]);
  assertAppCatalogUpdate(legacy, emergency, publicKey);

  const stale = await build(3, legacy);
  assertAppCatalogUpdate(legacy, stale, publicKey);
  assert.throws(() => assertAppCatalogUpdate(emergency, stale, publicKey), /retain all published revocations/);
  const staleWithRevocations = await build(3, legacy, [revoked]);
  assert.throws(() => assertAppCatalogUpdate(emergency, staleWithRevocations, publicKey), /changed after signing/);
  assert.throws(() => assertAppCatalogUpdate(emergency, undefined, publicKey), /cannot be removed/);
  assert.throws(() => assertAppCatalogUpdate(emergency, emergency, publicKey), /exceed the published sequence/);

  const fresh = await build(3, emergency);
  assert.deepEqual(readBody(fresh).revokedManifestDigests, [revoked]);
  assertAppCatalogUpdate(emergency, fresh, publicKey);
});
