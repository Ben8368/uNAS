import { browserTabs } from '@kernel/browser';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
type Poll<T> = { value?: T; reason?: string; timeoutError?: Error };
export type ImageFile = { name: string; type: string; base64: string };

export class SiteAdapterError extends Error {
  constructor(public readonly adapterId: string, message: string) {
    super(message);
  }
}

export async function waitFor<T>(poll: () => Promise<Poll<T>>, until: number, description: string, signal: AbortSignal): Promise<T> {
  let reason = '';
  let timeoutError: Error | undefined;
  while (Date.now() < until) {
    signal.throwIfAborted();
    const next = await poll();
    signal.throwIfAborted();
    if (next.value !== undefined) return next.value;
    reason = next.reason || reason;
    timeoutError = next.timeoutError;
    await sleep(1000);
  }
  signal.throwIfAborted();
  if (timeoutError) throw timeoutError;
  throw new Error(`${description}超时${reason ? `：${reason}` : ''}`);
}

export async function loadedTab(tabId: number, origin: string, signal: AbortSignal) {
  return waitFor(async () => {
    const tab = await browserTabs.get(tabId);
    if (tab.status !== 'complete' || tab.pendingUrl && tab.pendingUrl !== tab.url || tab.url === 'about:blank') return {};
    if (!tab.url || new URL(tab.url).origin !== origin) throw new Error('任务标签页已跳转，请检查登录或授权状态。');
    return { value: tab };
  }, Date.now() + 45_000, '网页加载', signal);
}
