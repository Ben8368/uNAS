import { ImageClipboard } from '@webos/driver-sdk/image-clipboard';
import type { Reference } from './types';

// 粘贴事件中的文件来自浏览器交付的系统剪贴板内容。部分浏览器只填充 items。
export function pastedImages(data: DataTransfer): File[] {
  const files = Array.from(data.files ?? []);
  if (files.length) return files;
  return Array.from(data.items ?? []).filter(item => item.kind === 'file')
    .map(item => item.getAsFile()).filter((file): file is File => file !== null);
}

export async function referenceImages(files: File[]): Promise<Reference[]> {
  if (!files.length || files.length > 10 || files.some(file => !['image/png', 'image/jpeg'].includes(file.type)
    || !file.size || file.size > 5 * 1024 * 1024)) throw new Error('最多十张 JPEG 或 PNG，每张不超过 5 MB。');
  const clipboard = new ImageClipboard(new AbortController().signal);
  try {
    for (const file of files) {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('读取参考图失败。'));
        reader.readAsDataURL(file);
      });
      clipboard.copy({ name: file.type === 'image/png' ? 'reference.png' : 'reference.jpg', type: file.type, base64 });
    }
    return await clipboard.paste(files.length, async images => images);
  } finally { clipboard.clear(); }
}
