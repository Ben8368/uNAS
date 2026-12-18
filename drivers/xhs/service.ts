import { browserTabs, executeTopFrame } from '@kernel/browser';
import { loadedTab, SiteAdapterError, waitFor, type ImageFile } from '@webos/driver-sdk/page';
import { type Cover, type SearchSelectors as Settings, type SearchAdapter } from '@webos/driver-sdk/contracts';
import { origin } from './validate';
import { requireCurrentSearchDriver, resolveSearchDriver } from './distribution';
import { readSearch } from './xhs';
import { imageUrl, matchNotes, noteId, parseSearchResponse, searchEndpoint, type SearchItem } from './response';
import { recordDiagnostic } from '@webos/runtime-sdk/diagnostic-writer';

export const selectors = {
  card: 'section.note-item, div.note-item',
  cover: 'a.cover img, img.cover, a[href*="/explore/"] img, a[href*="/search_result/"] img',
};
export const searchUrl = (place: string) => `${origin}/search_result/?keyword=${encodeURIComponent(place)}&source=web_search_source_normal`;

// 网站在同一文档内切换到综合结果地址，部分浏览器会同时去掉末尾斜杠。
function searchAddresses(place: string) {
  const initial = new URL(searchUrl(place)).href;
  const canonical = initial.replace('/search_result/?', '/search_result?');
  return [initial, canonical, initial + '&type=51', canonical + '&type=51'];
}

function matchesSearch(raw: string, addresses: string[]) {
  if (!raw || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  url.hash = '';
  return addresses.includes(url.href);
}

export async function findCovers(place: string, settings: Settings, signal: AbortSignal, adapter: SearchAdapter) {
  signal.throwIfAborted();
  const module = adapter.id;
  const start = Date.now();
  const duration = () => Math.min(600_000, Math.max(0, Date.now() - start));
  const addresses = searchAddresses(place);
  let id: number | undefined;
  let code: Parameters<typeof recordDiagnostic>[0]['code'] = 'driver-check';
  await recordDiagnostic({ module, event: 'search-started', level: 'normal' });
  try {
    const current = await resolveSearchDriver();
    signal.throwIfAborted();
    await requireCurrentSearchDriver(current);
    const card = settings.card === selectors.card ? current.card : settings.card;
    const cover = settings.cover === selectors.cover ? current.cover : settings.cover;
    const { openSearchPage, readSearchResponse } = await import('@webos/runtime-sdk/boot');
    signal.throwIfAborted();
    code = 'page-changed';
    ({ id } = await openSearchPage(addresses[0], searchEndpoint, addresses));
    await loadedTab(id, origin, signal);
    const { documentId, result: href } = await executeTopFrame({ tabId: id }, 'ISOLATED', () => location.href, []);
    if (!documentId || !matchesSearch(href, addresses)) throw new Error('无法确认小红书搜索任务页面。');
    let items: SearchItem[];
    const covers = await waitFor<Cover[]>(async () => {
      code = 'page-changed';
      const tab = await browserTabs.get(id);
      if (tab.active || tab.pinned || !matchesSearch(tab.url, addresses) || tab.pendingUrl && tab.pendingUrl !== tab.url)
        throw new Error('搜索任务页面已变化。');
      const { result } = await executeTopFrame({ tabId: id, documentIds: [documentId] }, 'ISOLATED', readSearch, [place, card, cover]);
      if (result.error) throw new Error(result.error);
      if (!items) {
        code = 'response-timeout';
        const response = await readSearchResponse(id, documentId);
        if (!response) return { timeoutError: new SiteAdapterError('xhs-adapter', '未能获取当前关键词的搜索响应。') };
        code = 'response-invalid';
        await recordDiagnostic({ module, event: 'search-response', level: response.status === 200 ? 'normal' : 'warning', status: response.status });
        items = parseSearchResponse(response);
      }
      code = 'cover-link-mismatch';
      const covers = matchNotes(items, result.records);
      if (covers.length !== 5) return { timeoutError: new SiteAdapterError('xhs-adapter', '无法将搜索结果与五条笔记链接对应。') };
      return { value: covers };
    }, Date.now() + 45_000, '小红书图片搜索', signal);
    await recordDiagnostic({ module, event: 'search-completed', level: 'normal', durationMs: duration() });
    return covers;
  } catch (error) {
    if (!signal.aborted) await recordDiagnostic({ module, event: 'search-failed', level: 'error', code, durationMs: duration() });
    throw error;
  } finally {
    // 只关闭仍由任务持有的原搜索页。
    if (id !== undefined) try {
      const tab = await browserTabs.get(id);
      if (!tab.active && !tab.pinned && matchesSearch(tab.pendingUrl ?? tab.url, addresses)) await browserTabs.close(id);
    } catch { }
  }
}

const imageExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' };

export async function readImage(cover: Cover, index: number, signal: AbortSignal): Promise<ImageFile> {
  signal.throwIfAborted();
  const url = imageUrl(cover.url);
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

async function openSource(source: Cover, download: boolean) {
  if (download) imageUrl(source.url);
  else noteId(source.noteUrl);
  const { openSearchSource } = await import('@webos/runtime-sdk/boot');
  return openSearchSource(download ? source.url : source.noteUrl, download);
}

export const services = {
  'images.search.v1': { origins: [`${origin}/*`, 'https://*.xiaohongshu.com/*', 'https://*.xhscdn.com/*'], selectors, searchUrl, findCovers, readImage, openSource },
};
