import { browserTabs, executeTopFrame } from '@kernel/browser';
import { loadedTab, SiteAdapterError, waitFor, type ImageFile } from '@webos/driver-sdk/page';
import { type Chat, type VisionSelectors as Settings, type VisionAdapter } from '@webos/driver-sdk/contracts';
import { origin } from './validate';
import { doubaoPage } from './doubao';

export const selectors = {
  editor: 'textarea.semi-input-textarea, textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"][data-placeholder]',
  send: '[data-testid="chat_input_send_button"], [data-testid="send_button"], button[aria-label="发送"], button[title="发送"], [role="button"][aria-label="发送"], button[aria-label="Send"]',
  composer: '',
  attachments: '',
  reply: '[data-testid*="assistant"], [data-message-role="assistant"], [data-role="assistant"], [class*="markdown"]',
};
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

export const legacyAdapter: VisionAdapter = {
  id: 'doubao-adapter', origin,
  editor: 'textarea.semi-input-textarea, textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"][data-placeholder]',
  send: "[data-testid='chat_input_send_button'], [data-testid='send_button'], button[aria-label='发送'], button[title='发送'], [role='button'][aria-label='发送'], button[aria-label='Send']",
  composer: '', attachments: '',
  reply: "[data-testid*='assistant'], [data-message-role='assistant'], [data-role='assistant'], [class*='markdown']",
};

type Job = { aiUrl: string; aiTab?: number; chat?: Chat; token: string };

async function bindChat(tabId: number) {
  const { documentId, result: url } = await executeTopFrame({ tabId }, 'ISOLATED', () => location.href, []);
  const page = new URL(url);
  if (!documentId || page.origin !== origin || !/^\/chat(?:\/[\w-]+)?\/?$/.test(page.pathname)) {
    throw new Error('无法确认豆包任务会话。');
  }
  return { tabId, documentId, url };
}

export function chatSettings(settings: Settings, adapter: VisionAdapter) {
  const merged = { ...selectors, ...adapter };
  for (const key of ['editor', 'send', 'composer', 'attachments', 'reply'] as const) {
    if (settings[key] !== undefined && settings[key] !== selectors[key]) merged[key] = settings[key];
  }
  return merged;
}

async function useChat(chat: Chat, settings: Settings, adapter: VisionAdapter, action: string, payload = {}) {
  const expectedPath = action === 'reply' ? undefined : new URL(chat.url).pathname;
  const { result } = await executeTopFrame({ tabId: chat.tabId, documentIds: [chat.documentId] }, 'MAIN', doubaoPage,
    [action, chatSettings(settings, adapter), { ...payload, expectedPath }]);
  if ('error' in result && result.error) throw new Error(result.error);
  if (action !== 'inspect' && result.selectorMissing) throw new SiteAdapterError('doubao-adapter', result.selectorMissing);
  return result;
}

export async function openChat(settings: Settings, adapter: VisionAdapter, signal: AbortSignal) {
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
    await waitFor(async () => {
      const state = await useChat(chat, settings, adapter, 'inspect');
      if (!state.ready) return { timeoutError: new SiteAdapterError('doubao-adapter', state.selectorMissing) };
      if (state.count || state.draft?.trim()) throw new Error('豆包新聊天不为空，已保护现有草稿。');
      return { value: true };
    }, Date.now() + 35_000, '豆包输入区', signal);
    return {
      chat, stopTracking,
      async release(address: string) {
        if (!owned || !conversationUrl(address)) return;
        try {
          const current = await bindChat(id);
          const tab = await browserTabs.get(id);
          if (owned && current.documentId === chat.documentId && conversationUrl(current.url) === address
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

export async function prepareChat(chat: Chat, settings: Settings, adapter: VisionAdapter, files: ImageFile[], prompt: string, token: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const upload = await useChat(chat, settings, adapter, 'upload', { files });
  if (!upload.triggered) throw new Error('豆包上传状态不明确。');
  let repeats = 0;
  await waitFor(async () => {
    const state = await useChat(chat, settings, adapter, 'inspect');
    if (state.selectorMissing) return { timeoutError: new SiteAdapterError('doubao-adapter', state.selectorMissing) };
    if (state.count > 5) throw new Error('豆包检测到超过 5 张附件。');
    repeats = state.count === 5 && !state.busy ? repeats + 1 : 0;
    return repeats >= 3 ? { value: true } : { reason: `附件预览 ${state.count ?? 0}/5` };
  }, Date.now() + 90_000, '上传确认', signal);
  signal.throwIfAborted();
  const filled = await useChat(chat, settings, adapter, 'fill', { prompt, token });
  if (!filled.filled) throw new Error('提示词未成功写入。');
  await waitFor(async () => {
    const state = await useChat(chat, settings, adapter, 'inspect');
    if (state.selectorMissing) return { timeoutError: new SiteAdapterError('doubao-adapter', state.selectorMissing) };
    return state.enabled && state.count === 5 && !state.busy && state.draft?.trim() === prompt.trim()
      ? { value: true } : { reason: '等待发送按钮、提示词和 5 张附件就绪' };
  }, Date.now() + 20_000, '发送准备', signal);
}

export async function sendChat(chat: Chat, settings: Settings, adapter: VisionAdapter, token: string, prompt: string) {
  const { result } = await executeTopFrame({ tabId: chat.tabId, documentIds: [chat.documentId] }, 'MAIN', doubaoPage,
    ['request', chatSettings(settings, adapter), { prompt, expectedPath: new URL(chat.url).pathname }]);
  if (result.status !== 200 || !result.type.includes('text/event-stream')) throw new Error('豆包直发请求失败。');
  const events = result.text.split(/\r?\n/);
  const payloads: Array<{ event: string; data: any }> = [];
  for (let i = 0; i < events.length; i++) {
    if (!events[i].startsWith('event:')) continue;
    const event = events[i].slice(6).trim();
    const data = events[i + 1]?.startsWith('data:') ? events[i + 1].slice(5).trim() : '';
    try { payloads.push({ event, data: JSON.parse(data) }); } catch { }
  }
  const ack = payloads.find(item => item.event === 'SSE_ACK')?.data?.ack_client_meta;
  const done = payloads.some(item => item.event === 'SSE_REPLY_END');
  if (!ack?.conversation_id || !done) throw new Error('豆包直发回复未完整结束，会话状态待核对。');
  chat.url = `${origin}/chat/${ack.conversation_id}`;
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

export async function readChat(chat: Chat, settings: Settings, adapter: VisionAdapter, token: string, originalUrl: string) {
  const result = await useChat(chat, settings, adapter, 'reply', { token });
  const address = conversationUrl(originalUrl) ?? conversationUrl(chat.url);
  if (address && conversationUrl(result.url) !== address) throw new Error('豆包已离开原核验会话。');
  return result;
}

export const services = {
  'ai.vision.v1': { origins: [`${origin}/*`], selectors, AI_URL, conversationUrl, legacyAdapter, openChat, prepareChat, sendChat, reconnectChat, readChat },
};
