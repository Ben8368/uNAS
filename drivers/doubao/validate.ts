import { readOperations, selector } from '@webos/driver-sdk/site-adapters';
import type { VisionAdapter } from '@webos/driver-sdk/contracts';

export const origin = 'https://www.doubao.com';
export function validate(source: string, id: string): VisionAdapter {
  const { editor, send, composer, attachments, reply } = readOperations(source, 'doubao', origin);
  if (id !== 'doubao-adapter' || !selector(editor) || !selector(send) || !selector(composer, true)
    || !selector(attachments, true) || !selector(reply)) throw new Error('豆包适配包 ID 或选择器无效。');
  return { id, origin, editor, send, composer, attachments, reply };
}
