import { createPublicKey } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSystemPatch } from './build-system.mjs';

const [base, target, output = 'dist/system'] = process.argv.slice(2);
const encodedKey = process.env.SYSTEM_PUBLIC_KEY_B64;
if (!base || !target || !encodedKey) {
  throw new Error('请设置 SYSTEM_PUBLIC_KEY_B64，并传入基准 PAT 与目标 PAT。');
}
const key = createPublicKey({ key: Buffer.from(encodedKey, 'base64'), type: 'spki', format: 'der' });
const [previous, next] = await Promise.all([readFile(base), readFile(target)]);
const patch = createSystemPatch(previous, next, key);
if (patch) {
  await mkdir(output, { recursive: true });
  await writeFile(join(output, patch.name), patch.bytes);
  console.log(`已生成 ${join(output, patch.name)}`);
} else {
  console.log('当前版本应发行完整 PAT。');
}
