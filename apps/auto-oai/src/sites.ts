import { browserPermissions } from '@kernel/browser';
import { search, vision, visionOrigins, siteOrigins } from './drivers';
export { waitFor } from '@webos/driver-sdk/page';
export const { findCovers, readImage } = search.service;
export const { openChat, prepareChat, sendChat, reconnectChat, readChat } = vision.service;

export async function requireSitePermissions(recovery = false) {
  if (!await browserPermissions.hasOrigins(recovery ? visionOrigins : siteOrigins)) {
    throw new Error('请从地点核验窗口授权所需的网站访问。');
  }
}
