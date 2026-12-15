import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildAppDistribution } from './build-app-distribution.mjs';
import { buildDriverDistribution } from './build-driver-distribution.mjs';

const kind = process.argv[2];
if (kind !== 'apps' && kind !== 'drivers') throw new Error('请选择 apps 或 drivers。');
const build = kind === 'apps' ? buildAppDistribution : buildDriverDistribution;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const output = join(import.meta.dirname, '../../dist', 'preview-' + kind);
await mkdir(output, { recursive: true });
await build({ key: privateKey, sequence: Date.now(), output });
await writeFile(join(output, 'preview.spki'), publicKey.export({ format: 'der', type: 'spki' }).toString('base64'));
console.log('已生成预览套件 ' + output);
