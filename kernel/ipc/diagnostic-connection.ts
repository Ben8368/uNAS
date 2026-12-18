import { readDiagnostics } from '../hal/diagnostics';

const storageKey = 'webkernel:diagnostics-reader:v1';
const extensionId = /^[a-p]{32}$/;
const revisionId = /^[a-f0-9-]{36}$/;
let busy = false;

export async function getDiagnosticConnection() {
  const { [storageKey]: stored } = await chrome.storage.local.get<{
    [storageKey]?: string | { reader: unknown; revision: unknown };
  }>(storageKey);
  const { reader, revision } = typeof stored === 'string' ? { reader: stored, revision: '' } : stored ?? {};
  return {
    extensionId: chrome.runtime.id,
    reader: typeof reader === 'string' && extensionId.test(reader) ? reader : '',
    revision: typeof revision === 'string' && revisionId.test(revision) ? revision : '',
  };
}

export async function setDiagnosticReader(value: unknown) {
  const { reader, revision } = (value ?? {}) as { reader?: unknown; revision?: unknown };
  if (typeof reader !== 'string' || (reader !== '' && !extensionId.test(reader)) || reader === chrome.runtime.id)
    throw new Error('请输入另一个 Chrome 扩展的 32 位 ID。');
  if (typeof revision !== 'string' || (revision !== '' && !revisionId.test(revision)))
    throw new Error('请重新打开扩展连接设置。');
  return navigator.locks.request(storageKey, async () => {
    const current = await getDiagnosticConnection();
    if (revision !== current.revision) return { ...current, updated: false };
    const next = { reader, revision: crypto.randomUUID() };
    await chrome.storage.local.set({ [storageKey]: next });
    return { ...current, ...next, updated: true };
  });
}

export function registerDiagnosticConnection() {
  chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
    if (!sender.id || !extensionId.test(sender.id) || !sender.url?.startsWith(`chrome-extension://${sender.id}/`)
      || message?.type !== 'unas.logs.read.v1'
      || Object.keys(message).some(key => key !== 'type' && key !== 'after' && key !== 'limit')) return false;

    void (async () => {
      const current = await getDiagnosticConnection();
      if (current.reader !== sender.id) return { ok: false, error: 'not-authorized' };
      if (busy) return { ok: false, error: 'busy' };
      busy = true;
      try {
        const entries = await readDiagnostics(message.after, message.limit === undefined ? 100 : message.limit);
        const latest = await getDiagnosticConnection();
        if (latest.reader !== sender.id || latest.revision !== current.revision)
          return { ok: false, error: 'not-authorized' };
        return { ok: true, entries };
      } finally {
        busy = false;
      }
    })().then(respond, () => respond({ ok: false, error: 'read-failed' }));
    return true;
  });
}
