import { readOperations } from '@webos/driver-sdk/site-adapters';
import type { VisionAdapter } from '@webos/driver-sdk/contracts';

export const origin = 'https://www.doubao.com';

export function validate(source: string, id: string): VisionAdapter {
  const { prepare, completion } = readOperations(source, 'doubao', origin);
  if (id !== 'doubao-adapter' || prepare !== '/alice/resource/prepare_upload' || completion !== '/chat/completion')
    throw new Error('豆包网络接口配置无效。');
  return { id, origin, editor: '', send: '', composer: '', attachments: '', reply: '' };
}
