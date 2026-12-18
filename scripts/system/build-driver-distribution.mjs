import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertReleasePublicKey, reportRelease, sha256 } from './release-audit.mjs';

const keyId = 'core-driver-v1';
const id = 'xhs-search';
const digestPattern = /^[a-f0-9]{64}$/;
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const lifetime = 30 * 24 * 60 * 60 * 1000;
const isDigest = value => typeof value === 'string' && digestPattern.test(value);

function validRevocations(digests) {
  return Array.isArray(digests) && digests.length <= 256
    && new Set(digests).size === digests.length && digests.every(isDigest);
}

function envelope(document, key) {
  const body = Buffer.from(JSON.stringify(document));
  return Buffer.from(`${JSON.stringify({
    keyId, body: body.toString('base64'), signature: sign('RSA-SHA256', body, key).toString('base64'),
  })}\n`);
}

export async function buildDriverDistribution({
  key, sequence, output, now = Date.now(), revokedDigests = [], previousCatalogSha256 = null, releaseTag,
}) {
  if (key.asymmetricKeyType !== 'rsa' || !Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error('An RSA driver key and positive catalog sequence are required.');
  }
  if (!validRevocations(revokedDigests)) {
    throw new Error('Invalid revoked driver digests.');
  }
  if (previousCatalogSha256 !== null && !isDigest(previousCatalogSha256)) throw new Error('Invalid previous driver catalog digest.');
  const definition = JSON.parse(await readFile(new URL('../../drivers/xhs/driver.json', import.meta.url), 'utf8'));
  const { version, selectors } = definition;
  const validSelector = value => typeof value === 'string' && value.length <= 500 && Boolean(value.trim());
  if (definition.type !== 'site-driver' || definition.schemaVersion !== 1 || definition.id !== id
    || typeof version !== 'string' || !versionPattern.test(version) || definition.origin !== 'https://www.xiaohongshu.com'
    || definition.operation !== 'read-search-covers' || !validSelector(selectors?.card) || !validSelector(selectors?.cover)) {
    throw new Error('Invalid read-only search driver.');
  }
  const asset = envelope({ type: 'site-driver', schemaVersion: 1, id, version,
    origin: definition.origin, operation: definition.operation, selectors: { card: selectors.card, cover: selectors.cover } }, key);
  const driver = { id, version, sha256: sha256(asset), ...(releaseTag && { releaseTag, assetName: `driver-${id}-v${version}.json` }) };
  const catalog = envelope({
    type: 'driver-catalog', schemaVersion: 1, sequence,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + lifetime).toISOString(),
    previousCatalogSha256, releaseTag, driver: revokedDigests.includes(driver.sha256) ? null : driver, revokedDigests,
  }, key);
  const tag = `driver-${id}-v${version}`;
  const directory = join(output, tag);
  await mkdir(directory, { recursive: true });
  await Promise.all([writeFile(join(directory, 'driver.json'), asset), writeFile(join(output, 'drivers.json'), catalog)]);
  return { tag, driver };
}

export function readDriverCatalog(text, publicKey) {
  if (text === undefined) return { sequence: 0, revokedDigests: [] };
  const envelope = JSON.parse(text);
  const body = Buffer.from(envelope.body, 'base64');
  if (envelope.keyId !== keyId || !verify('RSA-SHA256', body, publicKey, Buffer.from(envelope.signature, 'base64'))) {
    throw new Error('The driver catalog signature does not match the driver key.');
  }
  const catalog = JSON.parse(body);
  const { driver, revokedDigests } = catalog;
  const invalidDriver = driver !== null && (
    driver?.id !== id || typeof driver.version !== 'string' || !versionPattern.test(driver.version)
      || !isDigest(driver.sha256) || revokedDigests.includes(driver.sha256)
      || driver.releaseTag !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(driver.releaseTag)
      || driver.assetName !== undefined && driver.assetName !== `driver-${id}-v${driver.version}.json`
  );
  if (catalog.type !== 'driver-catalog' || catalog.schemaVersion !== 1 || !Number.isSafeInteger(catalog.sequence)
    || catalog.sequence < 1 || !validRevocations(revokedDigests)
    || catalog.releaseTag !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(catalog.releaseTag)
    || invalidDriver) {
    throw new Error('Invalid driver catalog.');
  }
  return catalog;
}

export function assertDriverCatalogUpdate(previous, next, publicKey) {
  if (next === undefined) throw new Error('The published driver catalog cannot be removed.');
  const prior = readDriverCatalog(previous, publicKey);
  const candidate = readDriverCatalog(next, publicKey);
  if (!(candidate.sequence > prior.sequence)) throw new Error('The new driver catalog sequence must exceed the published sequence.');
  if (prior.revokedDigests.some(digest => !candidate.revokedDigests.includes(digest))) {
    throw new Error('The new driver catalog must retain all published revocations. Sign it again.');
  }
  if (candidate.previousCatalogSha256 !== (previous === undefined ? null : sha256(previous))) {
    throw new Error('The published driver catalog changed after signing. Sign it again from current main.');
  }
}

export async function buildNextDriverDistribution(options, published) {
  const prior = readDriverCatalog(published, createPublicKey(options.key));
  if (!(options.sequence > prior.sequence)) throw new Error('The new driver catalog sequence must exceed the published sequence.');
  const requested = options.revokedDigests ?? [];
  if (!Array.isArray(requested)) throw new Error('A JSON list of revoked driver digests is required.');
  const result = await buildDriverDistribution({
    ...options,
    previousCatalogSha256: published === undefined ? null : sha256(published),
    revokedDigests: [...new Set([...prior.revokedDigests, ...requested])],
  });
  if (prior.driver?.version === result.driver.version && prior.driver.sha256 !== result.driver.sha256) {
    throw new Error('已发布驱动的相同版本不能改变字节，请升级驱动版本。');
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const encodedKey = process.env.CORE_DRIVER_SIGNING_PRIVATE_KEY_B64;
  if (!encodedKey) throw new Error('CORE_DRIVER_SIGNING_PRIVATE_KEY_B64 is required.');
  const key = createPrivateKey(Buffer.from(encodedKey, 'base64'));
  const publicKey = createPublicKey(key);
  if (process.argv.includes('--release')) assertReleasePublicKey(publicKey, 'CORE_DRIVER_PUBLIC_KEY_B64');
  const baseline = process.env.PUBLISHED_DRIVER_CATALOG;
  let published;
  if (baseline) {
    const bytes = await readFile(baseline);
    if (bytes.length) published = bytes;
  }
  if (!published) published = await readFile(new URL('../../registry/drivers.json', import.meta.url)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const sequence = process.env.RELEASE_TAG && process.env.DRIVER_CATALOG_SEQUENCE === undefined
    ? readDriverCatalog(published, publicKey).sequence + 1 : Number(process.env.DRIVER_CATALOG_SEQUENCE);
  const { tag, driver } = await buildNextDriverDistribution({
    key, sequence, releaseTag: process.env.RELEASE_TAG,
    now: process.env.BUNDLE_ISSUED_AT ? Date.parse(process.env.BUNDLE_ISSUED_AT) : undefined,
    revokedDigests: JSON.parse(process.env.DRIVER_CATALOG_REVOKED_DIGESTS || '[]'), output: 'dist/drivers',
  }, published);
  await reportRelease({
    kind: '签名驱动目录', key: publicKey, sequence, tag, driverSha256: driver.sha256,
    catalogSha256: sha256(await readFile('dist/drivers/drivers.json')),
  });
}
