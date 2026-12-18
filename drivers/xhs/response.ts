import { SiteAdapterError } from '@webos/driver-sdk/page';
import type { Cover } from '@webos/driver-sdk/contracts';
import { origin } from './validate';

export const searchEndpoint = 'https://so.xiaohongshu.com/api/sns/web/v2/search/notes';

function invalid(message: string): never {
  throw new SiteAdapterError('xhs-adapter', message);
}

export function imageUrl(raw: string) {
  const url = typeof raw === 'string' && raw.length <= 4096 && URL.canParse(raw) ? new URL(raw) : null;
  if (!url || url.username || url.password || url.port || url.hash || url.protocol !== 'https:' ||
      !/(^|\.)(xhscdn\.com|xiaohongshu\.com)$/.test(url.hostname)) invalid('图片地址不在许可域名。');
  return url;
}

export function noteId(raw: string) {
  const url = typeof raw === 'string' && raw.length <= 4096 && URL.canParse(raw) ? new URL(raw) : null;
  const match = url?.pathname.match(/^\/(?:search_result|explore|discovery\/item)\/([a-f0-9]{24})\/?$/);
  if (!match || url.origin !== origin || url.username || url.password || url.hash) invalid('无法确认小红书笔记地址。');
  return match[1];
}

export type SearchItem = { id: string; url: string; title: string };

export function parseSearchResponse({ status, text }: { status: number; text: string }): SearchItem[] {
  if (status !== 200 || !text || text.length > 2 * 1024 * 1024) invalid('未收到有效的小红书搜索响应，请检查登录和访问限制。');
  let packet;
  try { packet = JSON.parse(text); } catch { invalid('小红书搜索响应格式异常。'); }
  const items = packet?.data?.items;
  if (packet?.code !== 0 || packet?.success === false || !Array.isArray(items) || items.length > 100)
    invalid('小红书搜索失败或结果结构发生变化。');
  const seen = new Set<string>();
  const images = new Set<string>();
  const result: SearchItem[] = [];
  for (const item of items) {
    const card = item?.note_card ?? item?.noteCard;
    const kind = item?.model_type ?? item?.modelType;
    if (kind && kind !== 'note' || !card || card.type === 'video' || item.ad_info || card.ad_info ||
        item.adInfo || card.adInfo || card.is_ad || card.isAd) continue;
    const id = item.id;
    if (card.type !== 'normal' || typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id))
      invalid('无法确认小红书图文笔记类型或编号。');
    if (seen.has(id)) continue;
    const cover = card.cover;
    const info = cover?.info_list ?? cover?.infoList;
    const standard = Array.isArray(info) && info.find(i => (i?.image_scene ?? i?.imageScene) === 'WB_DFT');
    const raw = cover?.url_default || cover?.urlDefault || standard?.url || cover?.url;
    if (typeof raw !== 'string') invalid('小红书搜索响应缺少封面。');
    const url = imageUrl(raw.replace(/^http:\/\//, 'https://')).href;
    if (images.has(url)) continue;
    images.add(url);
    seen.add(id);
    const title = card.display_title ?? card.displayTitle ?? card.title;
    result.push({ id, url, title: typeof title === 'string' ? title.slice(0, 200) : '' });
  }
  if (result.length < 5) invalid('小红书搜索结果不足五张独立图文封面。');
  return result;
}

// 直接保留网站给出的完整笔记链接。只按笔记编号关联，不依赖瀑布流顺序或图片加载进度。
export function matchNotes(items: SearchItem[], records: any[][]): Cover[] {
  const links = new Map<string, string>();
  const excluded = new Set<string>();
  for (const [link, ad, video, cover] of records) {
    if (!link?.url) continue;
    const id = noteId(link.url);
    if (video || /^(广告|赞助)$/.test(ad?.text?.trim())) excluded.add(id);
    else if (cover) links.set(id, link.url);
  }
  const covers: Cover[] = [];
  for (const { id, url, title } of items) {
    if (excluded.has(id)) continue;
    const noteUrl = links.get(id);
    if (!noteUrl) continue;
    covers.push({ url, noteUrl, title });
    if (covers.length === 5) break;
  }
  return covers;
}
