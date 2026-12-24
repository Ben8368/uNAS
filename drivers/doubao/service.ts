import { browserTabs, executeTopFrame } from '@kernel/browser';
import { loadedTab, type ImageFile } from '@webos/driver-sdk/page';
import { type Chat, type VisionSelectors as Settings, type VisionAdapter } from '@webos/driver-sdk/contracts';
import { origin, networkConfig } from './validate';
import { completionBody, completionResult, type UploadedImage } from './completion';

// 保留旧任务所需的适配器字段，不再使用页面选择器。
export const selectors = { editor: '', send: '', composer: '', attachments: '', reply: '' };
export const AI_URL = `${origin}/chat/`;

export function conversationUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.origin === origin && !url.username && !url.password && /^\/chat\/[\w-]+\/?$/.test(url.pathname)) {
      return `${url.origin}${url.pathname.replace(/\/$/, '')}`;
    }
  } catch {
    // A missing or invalid address cannot identify a conversation.
  }
}

export const legacyAdapter: VisionAdapter = { id: 'doubao-adapter', origin, ...selectors, network: networkConfig };
type Job = { aiUrl: string; aiTab?: number; chat?: Chat; token: string };

async function bindChat(tabId: number) {
  const { documentId, result: url } = await executeTopFrame({ tabId }, 'ISOLATED', () => location.href, []);
  const page = new URL(url);
  if (!documentId || page.origin !== origin || !/^\/chat(?:\/[\w-]+)?\/?$/.test(page.pathname)) {
    throw new Error('无法确认豆包任务会话。');
  }
  return { tabId, documentId, url };
}

// 上传协议只使用已确认的公开接口和参数，不再检查页面控件。
export function assertVisionReady() {
  return;
}

async function visionCall(method: 'vision.upload' | 'vision.request' | 'vision.read', target: any, payload: any, network: unknown) {
  const api = await import('@webos/runtime-sdk/boot');
  if (method === 'vision.upload') return api.uploadVisionImages(target, payload.files, network);
  if (method === 'vision.request') return api.requestVisionCompletion(target, payload.body, payload.token, network);
  return api.readVisionConversation(target, payload.conversationId, network);
}

function decodedSize(base64: string) {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor(base64.length * 3 / 4) - padding;
}

function imageDimensions(base64: string, type: string): { width: number; height: number } | undefined {
  let bytes: Uint8Array;
  try {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    return undefined;
  }
  const view = new DataView(bytes.buffer);
  const valid = (width: number, height: number) => width >= 1 && height >= 1 && width <= 10000 && height <= 10000 ? { width, height } : undefined;
  if (type === 'image/png' && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && view.getUint32(16) <= 10000 && view.getUint32(20) <= 10000) {
    return valid(view.getUint32(16), view.getUint32(20));
  }
  if (type === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const length = view.getUint16(offset + 2);
      if (length < 2) return undefined;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return valid(view.getUint16(offset + 7), view.getUint16(offset + 5));
      }
      offset += 2 + length;
    }
    return undefined;
  }
  if (type === 'image/webp' && bytes.length >= 30 && new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF'
    && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP') {
    const chunk = new TextDecoder().decode(bytes.slice(12, 16));
    if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return valid(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return valid((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return valid(width, height);
    }
  }
  return undefined;
}

export async function openChat(_settings: Settings, _adapter: VisionAdapter, signal: AbortSignal) {
  signal.throwIfAborted();
  const { id, active } = await browserTabs.open({ url: AI_URL, active: false });
  let owned = !active;
  let firstConversation: string;
  function activated({ tabId }: { tabId: number }) {
    if (tabId === id) owned = false;
  }
  function updated(tabId: number, change: { url?: string; status?: string; pinned?: boolean }) {
    if (tabId !== id || !owned) return;
    if (change.pinned) owned = false;
    if (!change.url) return;
    const address = conversationUrl(change.url);
    if (address) {
      firstConversation ??= address;
      if (address !== firstConversation) owned = false;
    } else if (firstConversation || change.url !== AI_URL) {
      owned = false;
    }
  }
  function stopTracking() {
    browserTabs.activated.removeListener(activated);
    browserTabs.updated.removeListener(updated);
  }
  browserTabs.activated.addListener(activated);
  browserTabs.updated.addListener(updated);

  try {
    const tab = await loadedTab(id, origin, signal);
    if (tab.active || tab.pinned) owned = false;
    const chat = await bindChat(id);
    if (conversationUrl(chat.url)) throw new Error('豆包打开了已有会话，请检查后重试。');
    return {
      chat, stopTracking,
      async release(address: string, reply?: Chat) {
        if (!conversationUrl(address)) return;
        if (reply && reply.tabId !== id && reply.url === address) {
          try {
            const current = await bindChat(reply.tabId);
            const tab = await browserTabs.get(reply.tabId);
            if (current.documentId === reply.documentId && current.url === address
              && tab.url === address && !tab.active && !tab.pinned && !tab.pendingUrl) await browserTabs.close(reply.tabId);
          } catch {
            // 内核只关闭仍由任务持有的标签页。
          }
        }
        if (!owned) return;
        try {
          const current = await bindChat(id);
          const tab = await browserTabs.get(id);
          if (owned && current.documentId === chat.documentId && (conversationUrl(current.url) === address || current.url === chat.url)
            && tab.url === current.url && (!tab.pendingUrl || tab.pendingUrl === tab.url) && !tab.active && !tab.pinned) {
            await browserTabs.close(id);
          }
        } catch {
          // A closed, changed or inaccessible tab no longer needs cleanup.
        }
      },
    };
  } catch (error) {
    stopTracking();
    throw error;
  }
}

// 准备记录只在本次执行中有效。恢复任务没有这份记录，只能读取已保存的会话。
const prepared = new WeakMap<Chat, { token: string; prompt: string; images: UploadedImage[] }>();

export async function prepareChat(chat: Chat, _settings: Settings, adapter: VisionAdapter,
  files: ImageFile[], prompt: string, token: string, signal: AbortSignal) {
  signal.throwIfAborted();
  prepared.delete(chat);
  const names = files.map(file => file?.name);
  if (files.length !== 5 || new Set(names).size !== 5 || files.some(file => !file?.base64 || !file?.type?.startsWith('image/'))
    || !/^LC[A-Za-z0-9]{20}$/.test(token) || !prompt.includes(token) || conversationUrl(chat.url)) {
    throw new Error('需要空白对话、有效核验编号和五张独立图片。');
  }
  const dimensions = files.map(file => imageDimensions(file.base64, file.type));
  if (dimensions.some(size => !size)) throw new Error('无法读取图片尺寸。');
  const target = { tabId: chat.tabId, documentIds: [chat.documentId] };
  const result = await visionCall('vision.upload', target, { files: files.map(({ name, type, base64 }) => ({ name, type, base64 })) }, adapter.network ?? networkConfig);
  signal.throwIfAborted();
  const uris = (result as any)?.uris;
  if (!Array.isArray(uris) || uris.length !== 5 || new Set(uris).size !== 5) throw new Error('豆包未返回五张图片的上传结果。');
  const images: UploadedImage[] = files.map((file, index) => ({
    name: file.name, identifier: crypto.randomUUID(), key: uris[index],
    size: decodedSize(file.base64), width: dimensions[index]!.width, height: dimensions[index]!.height,
  }));
  prepared.set(chat, { token, prompt, images });
}

export async function sendChat(chat: Chat, _settings: Settings, adapter: VisionAdapter, token: string, prompt: string)
  : Promise<{ address: string; complete: boolean }> {
  const record = prepared.get(chat);
  prepared.delete(chat);
  if (!record || record.token !== token || record.prompt !== prompt) throw new Error('未确认本次任务的五张图片。');
  const body = completionBody(record.images, prompt, token);
  const result = await visionCall('vision.request', { tabId: chat.tabId, documentIds: [chat.documentId] }, { body, token }, adapter.network ?? networkConfig);
  const { conversationId, complete } = completionResult(result as any);
  if (!conversationId) throw new Error('无法确认豆包新会话。');
  return { address: origin + '/chat/' + conversationId, complete };
}

export async function reconnectChat(job: Job, signal: AbortSignal, settings: Settings, adapter: VisionAdapter): Promise<Chat> {
  const address = conversationUrl(job.aiUrl);
  if (job.chat) {
    try {
      const current = await bindChat(job.chat.tabId);
      if (current.documentId === job.chat.documentId && (!address || conversationUrl(current.url) === address)) return current;
    } catch { }
  }
  if (!job.chat && !address && job.aiUrl === AI_URL && Number.isInteger(job.aiTab) && job.aiTab > 0) {
    signal.throwIfAborted();
    const chat = await bindChat(job.aiTab);
    const original = conversationUrl(chat.url);
    if (original) {
      const reply = await readChat(chat, settings, adapter, job.token, original);
      signal.throwIfAborted();
      if (reply.text?.includes(job.token) && !reply.composerText?.includes(job.token)) return chat;
    }
    throw new Error('旧核验标签页没有原任务编号对应的会话。');
  }
  if (!address) throw new Error('原会话标签已关闭或已导航，且没有可核对的会话地址。');
  signal.throwIfAborted();
  const { id } = await browserTabs.open({ url: address, active: false });
  await loadedTab(id, origin, signal);
  const chat = await bindChat(id);
  if (conversationUrl(chat.url) !== address) throw new Error('豆包未打开原核验会话。');
  return chat;
}

// 只读查询当前任务编号对应的原会话，读取最后一条 AI 回复。
export async function readChat(chat: Chat, _settings: Settings, adapter: VisionAdapter, _token: string, originalUrl: string)
  : Promise<{ text: string; url: string; composerText?: string }> {
  const address = conversationUrl(originalUrl) ?? conversationUrl(chat.url);
  if (!address) throw new Error('没有可查询的豆包会话。');
  const conversationId = address.slice(address.lastIndexOf('/') + 1);
  const result = await visionCall('vision.read', { tabId: chat.tabId, documentIds: [chat.documentId] }, { conversationId }, adapter.network ?? networkConfig);
  const messages = Array.isArray((result as any)?.messages) ? (result as any).messages as any[] : [];
  let picked: any;
  let pickedIndex = -1;
  messages.forEach((message, index) => {
    if (message?.role === 2 && typeof message.text === 'string'
      && (!picked || message.created > picked.created || (message.created === picked.created && index > pickedIndex))) {
      picked = message;
      pickedIndex = index;
    }
  });
  return { text: picked?.text ?? '', url: address };
}

export const services = {
  'ai.vision.v1': { origins: [`${origin}/*`], selectors, AI_URL, conversationUrl, legacyAdapter, assertVisionReady, openChat, prepareChat, sendChat, reconnectChat, readChat },
};