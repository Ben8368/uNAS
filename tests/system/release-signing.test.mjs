import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

for (const [component, directory, catalog] of [
  ['APP', 'apps', 'catalog.json'],
  ['DRIVER', 'drivers', 'drivers.json'],
]) {
  test(`正式 ${component} 打包先核对仓库公钥`, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'unas-release-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    const script = fileURLToPath(new URL(`../../scripts/system/build-${component.toLowerCase()}-distribution.mjs`, import.meta.url));
    const env = {
      ...process.env,
      [`${component}_CATALOG_SEQUENCE`]: '1',
      [`CORE_${component}_SIGNING_PRIVATE_KEY_B64`]: Buffer.from(privateKey.export({ format: 'pem', type: 'pkcs8' })).toString('base64'),
    };
    const publicVariable = `CORE_${component}_PUBLIC_KEY_B64`;
    const output = join(cwd, 'dist', directory);
    function run(key) {
      const configured = key ? key.export({ format: 'der', type: 'spki' }).toString('base64') : '';
      return spawnSync(process.execPath, [script, '--release'], {
        cwd, encoding: 'utf8', env: { ...env, [publicVariable]: configured },
      });
    }

    const missing = run();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, new RegExp(`缺少发行公钥 ${publicVariable}`));
    const mismatch = run(other);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, new RegExp(`发行公钥 ${publicVariable} 不匹配`));
    assert.equal(existsSync(output), false);

    const matching = run(publicKey);
    assert.equal(matching.status, 0, matching.stderr);
    assert.ok(existsSync(join(output, catalog)));
  });
}
