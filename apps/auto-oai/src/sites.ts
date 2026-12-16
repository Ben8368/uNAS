import { browserPermissions } from '@kernel/browser';
export { waitFor } from '@webos/driver-sdk/page';

export async function requireSitePermissions(origins: string[]) {
  if (!await browserPermissions.hasOrigins(origins)) {
    throw new Error('请先授权访问所选驱动的网站。');
  }
}
