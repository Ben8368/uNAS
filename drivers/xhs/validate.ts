import { readOperations } from '@webos/driver-sdk/site-adapters';
import type { SearchAdapter } from '@webos/driver-sdk/contracts';

export const origin = 'https://www.xiaohongshu.com';
export function validate(source: string, id: string): SearchAdapter {
  const { search } = readOperations(source, 'xhs', origin);
  if (id !== 'xhs-adapter' || search !== 'https://so.xiaohongshu.com/api/sns/web/v2/search/notes')
    throw new Error('小红书网络接口配置无效。');
  return { id, origin, card: '', cover: '' };
}
