import { readOperations, selector } from '@webos/driver-sdk/site-adapters';
import type { SearchAdapter } from '@webos/driver-sdk/contracts';

export const origin = 'https://www.xiaohongshu.com';
export function validate(source: string, id: string): SearchAdapter {
  const covers = readOperations(source, 'xhs', origin).readSearchCovers;
  if (id !== 'xhs-adapter' || !selector(covers?.card) || !selector(covers?.cover)) {
    throw new Error('小红书适配包 ID 或选择器无效。');
  }
  return { id, origin, card: covers.card, cover: covers.cover };
}
