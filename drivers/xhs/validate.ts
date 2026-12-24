import { readOperations } from '@webos/driver-sdk/site-adapters';
import type { SearchAdapter } from '@webos/driver-sdk/contracts';

export const origin = 'https://www.xiaohongshu.com';
export function validate(source: string, id: string): SearchAdapter {
  const endpoint = readOperations(source, 'xhs', origin).searchResponse?.endpoint;
  let url: URL | undefined;
  try { url = new URL(endpoint); } catch { /* 接口地址无效。 */ }
  if (id !== 'xhs-adapter' || !url || url.protocol !== 'https:' || url.origin !== 'https://so.xiaohongshu.com'
    || url.pathname !== '/api/sns/web/v2/search/notes' || url.username || url.password || url.search || url.hash) {
    throw new Error('小红书适配包 ID 或搜索接口无效。');
  }
  return { id, origin, endpoint: url.href };
}