import { browserTabs, executeTopFrame } from '@kernel/browser';
import { loadedTab, type ImageFile } from '@webos/driver-sdk/page';
import { type Chat, type VisionSelectors as Settings, type VisionAdapter } from '@webos/driver-sdk/contracts';
import { origin } from './validate';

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

export const legacyAdapter: VisionAdapter = { id: 'doubao-adapter', origin, ...selectors };
type Job = { aiUrl: string; aiTab?: number; chat?: Chat; token: string };

async function bindChat(tabId: number) {
  const { documentId, result: url } = await executeTopFrame({ tabId }, 'ISOLATED', () => location.href, []);
  const page = new URL(url);
  if (!documentId || page.origin !== origin || !/^\/chat(?:\/[\w-]+)?\/?$/.test(page.pathname)) {
    throw new Error('无法确认豆包任务会话。');
  }
  return { tabId, documentId, url };
}

export function assertVisionReady(): never {
  throw new Error('豆包网络上传尚未启用。需要确认 scene_id 和 resource_type，并接入上传及会话查询协议。');
}

export async function openChat(_settings: Settings, _adapter: VisionAdapter, signal: AbortSignal) {
  signal.throwIfAborted();
  assertVisionReady();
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

// 未确认上传协议的必要参数时，在发出任何上传请求前暂停。
export async function prepareChat(_chat: Chat, _settings: Settings, _adapter: VisionAdapter,
  files: ImageFile[], prompt: string, token: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (files.length !== 5 || !/^LC[A-Za-z0-9]{20}$/.test(token) || !prompt.includes(token))
    throw new Error('需要有效核验编号和五张图片。');
  throw new Error('豆包网络上传尚未启用。请从正常上传请求确认 scene_id 和 resource_type，完成协议接入后恢复。');
}

export async function sendChat(_chat: Chat, _settings: Settings, _adapter: VisionAdapter, _token: string, _prompt: string)
  : Promise<{ address: string; complete: boolean }> {
  throw new Error('尚未确认五张图片的网络上传结果，已停止发送。');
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

export async function readChat(_chat: Chat, _settings: Settings, _adapter: VisionAdapter, _token: string, _originalUrl: string)
  : Promise<{ text: string; url: string; composerText?: string }> {
  throw new Error('豆包会话查询接口尚未确认，已暂停以保留原会话。');
}

export const services = {
  'ai.vision.v1': { origins: [`${origin}/*`], selectors, AI_URL, conversationUrl, legacyAdapter, assertVisionReady, openChat, prepareChat, sendChat, reconnectChat, readChat },
};
