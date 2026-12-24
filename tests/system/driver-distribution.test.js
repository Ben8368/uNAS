import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { requireCurrentSearchDriver, resolveSearchDriver, verifyDriverCatalog, verifySearchDriver } from '../../drivers/xhs/distribution.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const hash = text => createHash('sha256').update(text).digest('hex');
const definition = {
  type: 'site-driver', schemaVersion: 1, id: 'xhs-search', version: '1.0.0',
  origin: 'https://www.xiaohongshu.com', operation: 'read-search-response', endpoint: 'https://so.xiaohongshu.com/api/sns/web/v2/search/notes',
};

function envelope(document, keyId = 'core-driver-v1') {
  const body = Buffer.from(JSON.stringify(document));
  return JSON.stringify({ keyId, body: body.toString('base64'), signature: sign('RSA-SHA256', body, privateKey).toString('base64') });
}

const asset = envelope(definition);
const identity = { id: definition.id, version: definition.version, sha256: hash(asset) };
const now = Date.now();
const document = {
  type: 'driver-catalog', schemaVersion: 1, sequence: 1, driver: identity, revokedDigests: [],
  issuedAt: new Date(now - 1_000).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
};

test('driver verification requires a separate trust root, fixed scope, digest, and current catalog', async () => {
  const { driver, fence } = await verifyDriverCatalog(envelope(document), key, now);
  assert.deepEqual(driver, identity);
  assert.equal((await verifySearchDriver(asset, key, driver, fence.expires)).endpoint, 'https://so.xiaohongshu.com/api/sns/web/v2/search/notes');
  await assert.rejects(verifyDriverCatalog(envelope(document, 'core-app-v1'), key, now), /密钥标识/);
  await assert.rejects(verifyDriverCatalog(envelope(document), key, now + 60_000), /有效期/);
  await assert.rejects(verifySearchDriver(asset + ' ', key, driver, fence.expires), /摘要/);
  const foreign = envelope({ ...definition, origin: 'https://example.com' });
  await assert.rejects(verifySearchDriver(foreign, key, { ...driver, sha256: hash(foreign) }, fence.expires), /不兼容/);
});

test('a revoked catalog stops both resolution and use of a previously verified driver', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, '__CORE_DRIVER_PUBLIC_KEY_B64__');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, '__CORE_DRIVER_PUBLIC_KEY_B64__', original);
    else delete globalThis.__CORE_DRIVER_PUBLIC_KEY_B64__;
  });
  await assert.rejects(resolveSearchDriver(), /缺少小红书驱动目录验签公钥/);
  Object.defineProperty(globalThis, '__CORE_DRIVER_PUBLIC_KEY_B64__', { configurable: true, value: key });
  let fence;
  let index = envelope(document);
  const distribution = {
    catalog: async () => index,
    asset: async () => asset,
    readFence: async () => fence,
    saveFence: async next => { fence = next; },
  };
  const driver = await resolveSearchDriver(distribution);
  await requireCurrentSearchDriver(driver, distribution);
  index = envelope({ ...document, sequence: 2, driver: null, revokedDigests: [identity.sha256] });
  await assert.rejects(resolveSearchDriver(distribution), /没有可用/);
  await assert.rejects(requireCurrentSearchDriver(driver, distribution), /撤销/);
});
