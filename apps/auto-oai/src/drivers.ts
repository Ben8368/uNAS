import { driverFor } from '@webos/driver-sdk/resolve';
import { locationAppId } from './definition';

export const search = driverFor(locationAppId, 'images.search.v1');
export const vision = driverFor(locationAppId, 'ai.vision.v1');
export const paste = driverFor(locationAppId, 'images.paste.v1');
if (paste.id !== vision.id) throw new Error('图片粘贴与对话必须由同一个目标驱动提供。');
export const visionOrigins = vision.service.origins;
export const siteOrigins = [...new Set([...search.service.origins, ...visionOrigins])];
export const selectors = { ...search.service.selectors, ...vision.service.selectors };
export const defaults = { ...selectors, delay: 8, timeout: 240 };
export type Settings = typeof defaults;
export const { searchUrl } = search.service;
export const { AI_URL, conversationUrl } = vision.service;
