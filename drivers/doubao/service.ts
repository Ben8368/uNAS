import { browserTabs, executeTopFrame, executeImageAction } from '@kernel/browser';
import { loadedTab, SiteAdapterError, waitFor, type ImageFile } from '@webos/driver-sdk/page';
import { type Chat, type VisionSelectors as Settings, type VisionAdapter } from '@webos/driver-sdk/contracts';
import { origin } from './validate';
import { completionBody, completionResult, type UploadedImage } from './completion';
import { doubaoPage } from './doubao';

const previous = {
  editor: "textarea.semi-input-textarea, textarea, [contenteditable='true'][role='textbox'], [contenteditable='true'][data-placeholder]",
  reply: "[data-testid*='assistant'], [data-message-role='assistant'], [data-role='assistant'], [class*='markdown']",
  send: "[data-testid='chat_input_send_button'], [data-testid='send_button'], button[aria-label='发送'], button[title='发送'], [role='button'][aria-label='发送'], button[aria-label='Send']",
  composer: '', attachments: '',
};

export const selectors = {
  editor: "[data-testid='chat_input_input'] [contenteditable='true'], " + previous.editor,
  send: previous.send,
  composer: '#input-engine-container',
  attachments: "[data-testid='attachment_area'] [data-kind]",
  reply: "[data-testid='receive_message'] [data-testid='message_text_content'], " + previous.reply,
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

export const legacyAdapter: VisionAdapter = { id: 'doubao-adapter', origin, ...selectors };
const uploadInput = 'input[type="file"][data-testid="upload-file-input"][multiple]';
const mode = '[data-testid="chat_input_action_mode"]';
const busySelector = '[role="progressbar"], [aria-busy="true"], [class*="uploading"], [class*="upload-loading"]';

type Job = { aiUrl: string; aiTab?: number; chat?: Chat; token: string };

async function bindChat(tabId: number) {
  const { documentId, result: url } = await executeTopFrame({ tabId }, 'ISOLATED', () => location.href, []);
  const page = new URL(url);
  if (!documentId || page.origin !== origin || !/^\/chat(?:\/[\w-]+)?\/?$/.test(page.pathname)) {
    throw new Error('无法确认豆包任务会话。');
  }
  return { tabId, documentId, url };
}

export function chatSettings(settings: Settings, adapter: VisionAdapter = legacyAdapter) {
  const merged = { ...selectors, ...adapter };
  // 已安装的旧版适配包仍使用空容器和旧的 textarea 选择器。
  for (const key of ['editor', 'send', 'composer', 'attachments', 'reply'] as const) {
    if (adapter[key] === previous[key]) merged[key] = selectors[key];
    const value = settings[key];
    if (value === undefined || value === selectors[key] || value.replaceAll('"', "'") === previous[key]) continue;
    merged[key] = value;
  }
  return merged;
}

async function useChat(chat: Chat, settings: Settings, adapter: VisionAdapter, action: string, payload = {}) {
  const expectedPath = action === 'reply' ? undefined : new URL(chat.url).pathname;
  const { result } = await executeTopFrame({ tabId: chat.tabId, documentIds: [chat.documentId] }, 'MAIN', doubaoPage,
    [action, { ...chatSettings(settings, adapter), uploadInput, mode, modeLabel: '对话' }, { ...payload, expectedPath }]);
  if ('error' in result && result.error) throw new Error(result.error);
  if (action !== 'inspect' && result.selectorMissing) throw new SiteAdapterError('doubao-adapter', result.selectorMissing);
  return result;
}

export async function openChat(settings: Settings, adapter: VisionAdapter, signal: AbortSignal, transfer: 'upload' | 'paste' = 'upload') {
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
      if (transfer === 'upload' && 'file' in state && !state.file) return { timeoutError: new SiteAdapterError('doubao-adapter', '未识别到豆包上传控件。') };
      if (state.count || state.draft?.trim()) throw new Error('豆包新聊天不为空，已保护现有草稿。');
      return { value: true };
    }, Date.now() + 35_000, '豆包输入区', signal);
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

function imageInput(chat: Chat, settings: Settings, adapter: VisionAdapter, names: string[]) {
  return { url: chat.url, names, form: { ...chatSettings(settings, adapter), mode, modeLabel: '对话', busySelector } };
}

export async function prepareChat(chat: Chat, settings: Settings, adapter: VisionAdapter, files: ImageFile[], prompt: string, token: string, signal: AbortSignal,
  transfer: 'upload' | 'paste' = 'upload') {
  signal.throwIfAborted();
  const names = files.map(file => file.name);
  prepared.delete(chat);
  if (files.length !== 5 || new Set(names).size !== 5 || files.some(file => !file.base64 || !file.type.startsWith('image/'))
    || !/^LC[A-Za-z0-9]{20}$/.test(token) || !prompt.includes(token) || conversationUrl(chat.url)) {
    throw new Error('需要空白对话、有效核验编号和五张独立图片。');
  }
  if (transfer === 'paste') await pasteImages(chat, settings, adapter, files, signal);
  else {
    const upload = await useChat(chat, settings, adapter, 'upload', { files });
    if (!upload.triggered) throw new Error('豆包上传状态不明确。');
  }
  const target = { tabId: chat.tabId, documentIds: [chat.documentId] };
  const input = imageInput(chat, settings, adapter, names);
  const images = await waitFor<UploadedImage[]>(async () => {
    const state = await useChat(chat, settings, adapter, 'inspect');
    if (state.selectorMissing) return { timeoutError: new SiteAdapterError('doubao-adapter', state.selectorMissing) };
    if (state.count > 5 || state.draft?.trim()) throw new Error('豆包附件或草稿发生变化。');
    if (state.count !== 5 || state.busy || !state.enabled) return { reason: '等待五张图片上传完成' };
    const { result } = await executeImageAction(target, 'uploads', input);
    if ('images' in result && result.images?.length === 5) return { value: result.images };
    return { reason: '等待五张图片的上传结果' };
  }, Date.now() + 90_000, '上传确认', signal);
  prepared.set(chat, { token, prompt, images });
}

export async function sendChat(chat: Chat, settings: Settings, adapter: VisionAdapter, token: string, prompt: string) {
  const record = prepared.get(chat);
  prepared.delete(chat);
  if (!record || record.token !== token || record.prompt !== prompt) throw new Error('未确认本次任务的五张图片。');
  const state = await useChat(chat, settings, adapter, 'inspect');
  if (state.count !== 5 || state.busy || !state.enabled || state.draft?.trim()) throw new Error('豆包发送前状态已变化。');
  const input = imageInput(chat, settings, adapter, record.images.map(image => image.name));
  const { result } = await executeImageAction({ tabId: chat.tabId, documentIds: [chat.documentId] }, 'request',
    { ...input, token, body: completionBody(record.images, prompt, token) });
  if (!('status' in result)) throw new Error('豆包未返回发送状态。');
  const { conversationId, complete } = completionResult(result);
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

export async function readChat(chat: Chat, settings: Settings, adapter: VisionAdapter, token: string, originalUrl: string) {
  const result = await useChat(chat, settings, adapter, 'reply', { token });
  const address = conversationUrl(originalUrl) ?? conversationUrl(chat.url);
  if (address && conversationUrl(result.url) !== address) throw new Error('豆包已离开原核验会话。');
  return result;
}

// 只派发一次粘贴。调用方必须另行确认页面已接收，不能据此确认上传。
export async function pasteImages(chat: Chat, settings: Settings, adapter: VisionAdapter, files: ImageFile[], signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await useChat(chat, settings, adapter, 'paste', { files });
  if (!result.triggered) throw new Error('豆包粘贴状态不明确。');
  return result;
}

export const services = {
  'images.paste.v1': { pasteImages },
  'ai.vision.v1': { origins: [`${origin}/*`], selectors, AI_URL, conversationUrl, legacyAdapter, openChat, prepareChat, sendChat, reconnectChat, readChat },
};
