import { readDiagnostics } from '../hal/diagnostics';

const storageKey = 'webkernel:diagnostics-reader:v1';
const extensionId = /^[a-p]{32}$/;
let busy = false;

export async function getDiagnosticConnection() {
  const reader = (await chrome.storage.local.get(storageKey))[storageKey];
  return { extensionId: chrome.runtime.id, reader: typeof reader === 'string' && extensionId.test(reader) ? reader : '' };
}

export async function setDiagnosticReader(reader: unknown) {
  if (reader === '') return chrome.storage.local.remove(storageKey);
  if (typeof reader !== 'string' || !extensionId.test(reader) || reader === chrome.runtime.id)
    throw new Error('请输入另一个 Chrome 扩展的 32 位 ID。');
  await chrome.storage.local.set({ [storageKey]: reader });
}

export function registerDiagnosticConnection() {
  chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
    if (!sender.id || !extensionId.test(sender.id) || !sender.url?.startsWith(`chrome-extension://${sender.id}/`)
      || message?.type !== 'unas.logs.read.v1'
      || Object.keys(message).some(key => key !== 'type' && key !== 'after' && key !== 'limit')) return false;

    void (async () => {
      if ((await getDiagnosticConnection()).reader !== sender.id) return { ok: false, error: 'not-authorized' };
      if (busy) return { ok: false, error: 'busy' };
      busy = true;
      try {
        const entries = await readDiagnostics(message.after, message.limit === undefined ? 100 : message.limit);
        if ((await getDiagnosticConnection()).reader !== sender.id) return { ok: false, error: 'not-authorized' };
        return { ok: true, entries };
      } finally {
        busy = false;
      }
    })().then(respond, () => respond({ ok: false, error: 'read-failed' }));
    return true;
  });
}
