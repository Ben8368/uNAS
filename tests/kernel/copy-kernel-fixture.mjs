import { cp, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export async function copyKernelFixture(output) {
  for (const name of ['kernel', 'scripts/kernel', 'tsconfig.json', 'tsconfig.kernel.json', 'package.json', 'LICENSE']) {
    await cp(resolve(name), join(output, name), { recursive: true });
  }
  await symlink(resolve('node_modules'), join(output, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
}
