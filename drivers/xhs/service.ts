import { browserTabs, executeTopFrame } from '@kernel/browser';
import { loadedTab, SiteAdapterError, waitFor, type ImageFile } from '@webos/driver-sdk/page';
import { type Cover, type SearchSelectors as Settings, type SearchAdapter } from '@webos/driver-sdk/contracts';
import { origin } from './validate';
import { readSearch } from './xhs';

export const selectors = {
  card: 'section.note-item, div.note-item',
  cover: 'a.cover img, img.cover, a[href*="/explore/"] img, a[href*="/search_result/"] img',
};
export const searchUrl = (place: string) => `${origin}/search_result?keyword=${encodeURIComponent(place)}&source=web_search_source_normal`;

export async function findCovers(place: string, settings: Settings, signal: AbortSignal, adapter: SearchAdapter) {
  signal.throwIfAborted();
  const card = settings.card === selectors.card ? adapter.card : settings.card;
  const cover = settings.cover === selectors.cover ? adapter.cover : settings.cover;
  const address = searchUrl(place);
  const { id } = await browserTabs.open({ url: address, active: false });
  try {
    await loadedTab(id, origin, signal);
    const { documentId, result: href } = await executeTopFrame({ tabId: id }, 'ISOLATED', () => location.href, []);
    const target = new URL(href);
    if (!documentId || target.origin !== origin || !/^\/search_result\/?$/.test(target.pathname)
      || target.searchParams.get('keyword') !== place) throw new Error('无法确认小红书搜索任务页面。');
    let previous = '';
    let repeats = 0;
    return await waitFor(async () => {
      const { result } = await executeTopFrame({ tabId: id, documentIds: [documentId] }, 'ISOLATED', readSearch, [place, card, cover]);
      if (result.error) throw new Error(result.error);
      if (result.images.length !== 5) {
        repeats = 0;
        if (result.missingCover || result.cards === 0) {
          const message = result.missingCover ? '小红书笔记卡片未匹配封面选择器。' : '小红书未识别到搜索卡片，可能是没有结果或网页结构已变化。';
          return { timeoutError: new SiteAdapterError('xhs-adapter', message) };
        }
        return { reason: `识别到 ${result.images.length}/5 张有效封面` };
      }
      const key = result.images.map(image => image.url).join('\n');
      repeats = key === previous ? repeats + 1 : 1;
      previous = key;
      return repeats >= 3 ? { value: result.images as Cover[] } : {};
    }, Date.now() + 45_000, '小红书图片搜索', signal);
  } finally {
    // Close only the extension's search page if the user has not navigated elsewhere.
    try {
      const tab = await browserTabs.get(id);
      const url = new URL(tab.pendingUrl ?? tab.url);
      if (!tab.active && url.origin === origin && /^\/search_result\/?$/.test(url.pathname)
        && url.searchParams.get('keyword') === place) await browserTabs.close(id);
    } catch { }
  }
}

const imageExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' };

export async function readImage(cover: Cover, index: number, signal: AbortSignal): Promise<ImageFile> {
  const url = new URL(cover.url);
  if (url.protocol !== 'https:' || url.username || url.password || !/(^|\.)(xhscdn\.com|xiaohongshu\.com)$/.test(url.hostname)) {
    throw new Error('图片地址不在许可域名。');
  }
  const maxSize = 8 * 1024 * 1024;
  const response = (globalThis as any).webKernel ? await import('@webos/runtime-sdk/boot').then(async api => {
    const { type,base64 } = await api.imageBytes(url.href);
    signal.throwIfAborted();
    return new Response(Uint8Array.from(atob(base64),c => c.charCodeAt(0)),{ headers:{ 'content-type':type } });
  }) : await fetch(url.href, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  });
  if (!response.ok) throw new Error(`第 ${index + 1} 张图片无法读取 (HTTP ${response.status})。`);
  const type = (response.headers.get('content-type') || '').split(';')[0];
  if (!Object.hasOwn(imageExtensions, type)) throw new Error('图片格式不受支持。');
  if (Number(response.headers.get('content-length')) > maxSize || !response.body) throw new Error('图片超过 8 MB 或无法读取。');
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxSize) {
      await reader.cancel();
      throw new Error('图片超过 8 MB。');
    }
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
  let blob = new Blob(chunks, { type });
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width < 120 || bitmap.height < 120) throw new Error('图片尺寸不足。');
    if (blob.size > 2 * 1024 * 1024 || blob.type === 'image/avif') {
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
      if (blob.size > 3 * 1024 * 1024) throw new Error('图片压缩后仍过大。');
    }
  } finally {
    bitmap.close();
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += 32768) parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return { name: `image_${index + 1}.${imageExtensions[blob.type]}`, type: blob.type, base64: btoa(parts.join('')) };
}

export const services = {
  'images.search.v1': { origins: [`${origin}/*`, 'https://*.xiaohongshu.com/*', 'https://*.xhscdn.com/*'], selectors, searchUrl, findCovers, readImage },
};
