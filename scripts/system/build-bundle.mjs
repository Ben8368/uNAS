import { createPrivateKey, createPublicKey } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildAppDistribution, readAppCatalog, readAppPublicKey } from './build-app-distribution.mjs';
import { buildDriverDistribution, readDriverCatalog } from './build-driver-distribution.mjs';
import { compileSystem, createSystemPatch, signSystem } from './build-system.mjs';
import { checkChannel } from './check-channel.mjs';
import { assertReleasePublicKey } from './release-audit.mjs';

// 合集只发布可安装的文件。临时目录仅用于构建，不推进在线目录序号。
export async function buildBundle(kind, key, previous, output, destination, issued, env = process.env) {
  const active = createPublicKey(key);
  await mkdir(destination, { recursive: true });
  if (kind === 'app') {
    const keys = [active];
    if (env.CORE_APP_PREVIOUS_PUBLIC_KEY_B64) {
      keys.push(readAppPublicKey('CORE_APP_PREVIOUS_PUBLIC_KEY_B64', env.CORE_APP_PREVIOUS_PUBLIC_KEY_B64));
    }
    const prior = readAppCatalog(previous, keys);
    const bundles = await buildAppDistribution({
      key, output, sequence: prior.sequence + 1, revokedManifestDigests: prior.revokedManifestDigests,
    }, prior.apps);
    for (const { tag, entry } of bundles) {
      if (prior.revokedManifestDigests.includes(entry.manifestSha256)) throw new Error(tag + ' 已撤销，请升级版本。');
      await copyFile(join(output, tag, entry.id + '.wpk'), join(destination, tag + '.wpk'));
    }
  } else if (kind === 'driver') {
    const prior = readDriverCatalog(previous, active);
    const { tag, driver } = await buildDriverDistribution({
      key, output, sequence: prior.sequence + 1, revokedDigests: prior.revokedDigests,
    });
    if (prior.revokedDigests.includes(driver.sha256) ||
        (driver.version === prior.driver?.version && driver.sha256 !== prior.driver.sha256)) {
      throw new Error(tag + ' 已撤销或同版本内容已变更，请升级版本。');
    }
    await copyFile(join(output, tag, 'driver.json'), join(destination, tag + '.json'));
  } else if (kind === 'system') {
    if (!Number.isSafeInteger(issued) || issued > Date.now()) throw new Error('系统签发时间无效。');
    const { version } = JSON.parse(await readFile('system/package.json'));
    const baseline = JSON.parse(Buffer.from(JSON.parse(previous).body, 'base64'));
    const sequence = baseline.sequence + 1;
    if (!Number.isSafeInteger(sequence)) throw new Error('系统通道序号已耗尽。');
    const { pat, channel } = signSystem(await compileSystem({ driverKey: env.CORE_DRIVER_PUBLIC_KEY_B64 }), key, {
      version, issued, sequence, releaseTag: env.RELEASE_TAG, kernelApi: 2,
      revoked: [...new Set([...baseline.revoked, ...JSON.parse(env.SYSTEM_REVOKED_SHA256 || '[]')])],
    });
    checkChannel(previous, channel, active);
    await writeFile(join(destination, 'WebOS-v' + version + '.pat'), pat);
    if (env.RELEASE_TAG) await writeFile(join(destination, 'channel.json'), channel);
    if (env.SYSTEM_PATCH_BASE) {
      const patch = createSystemPatch(await readFile(env.SYSTEM_PATCH_BASE), pat, active);
      if (patch) await writeFile(join(destination, patch.name), patch.bytes);
    }
  } else throw new Error('未知的合集组件。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const kind = process.argv[2];
  const prefix = { app: 'CORE_APP', driver: 'CORE_DRIVER', system: 'SYSTEM' }[kind];
  if (kind === 'system' && !process.env.CORE_DRIVER_PUBLIC_KEY_B64) {
    throw new Error('正式 WebOS 构建需要 CORE_DRIVER_PUBLIC_KEY_B64。');
  }
  const key = createPrivateKey(Buffer.from(process.env[prefix + '_SIGNING_PRIVATE_KEY_B64'], 'base64'));
  assertReleasePublicKey(createPublicKey(key), prefix + '_PUBLIC_KEY_B64');
  await buildBundle(kind, key, await readFile('baseline.json'), 'dist/staging', 'dist/bundle',
    Date.parse(process.env.BUNDLE_ISSUED_AT));
}
