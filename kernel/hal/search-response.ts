// 只在临时注册的顶层任务页观察一次指定的搜索响应。原请求和响应均交还给网站。
function observeSearch() {
  const marker = new URLSearchParams(location.hash.slice(1));
  const key = marker.get('unas-search');
  const endpoint = marker.get('endpoint');
  if (!key || !/^[a-f0-9-]{36}$/.test(key) || !endpoint?.startsWith('https://')) return;
  const page = new URL(location.href);
  const keyword = page.searchParams.get('keyword');
  if (!keyword || page.searchParams.getAll('keyword').length !== 1) return;
  const limit = 2 * 1024 * 1024;
  const originalFetch = window.fetch;
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const targets = new WeakMap<XMLHttpRequest, URL>();
  const observer = new AbortController();
  const { signal } = observer;
  const state = { status: 0, text: '', ready: false, cancel };
  const slot = Symbol.for(key);
  if (window[slot]) return;
  Object.defineProperty(window, slot, { configurable: true, value: state });
  const stop = () => {
    clearTimeout(timer);
    observer.abort();
    if (window.fetch === observeFetch) window.fetch = originalFetch;
    if (XMLHttpRequest.prototype.open === open) XMLHttpRequest.prototype.open = originalOpen;
    if (XMLHttpRequest.prototype.send === send) XMLHttpRequest.prototype.send = originalSend;
  };
  const timer = setTimeout(() => finish(0, ''), 45000);
  function cancel() {
    stop();
    window.removeEventListener('pagehide', cancel);
    state.text = '';
    if (window[slot] === state) delete window[slot];
  }
  function finish(status: number, text: string) {
    if (signal.aborted) return;
    state.status = status;
    state.text = text;
    state.ready = true;
    stop();
  }
  function target(raw: string | URL) {
    try {
      const url = new URL(raw, page);
      if (url.origin + url.pathname === endpoint) return url;
    } catch {}
  }
  function matches(url: URL, body: unknown) {
    let params = url.searchParams;
    if (typeof body === 'string' && body.length <= 65536) {
      try { params = new URLSearchParams(JSON.parse(body)); }
      catch { params = new URLSearchParams(body); }
    } else if (body instanceof URLSearchParams) params = body;
    else if (body != null) return false;
    return params.get('keyword') === keyword && params.getAll('keyword').length === 1
      && (!params.has('page') || params.get('page') === '1');
  }
  async function readText(body: ReadableStream<Uint8Array>, budget: number) {
    const reader = body.getReader();
    const cancelRead = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancelRead, { once: true });
    const decoder = new TextDecoder();
    let size = 0, text = '';
    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) return signal.aborted ? null : text + decoder.decode();
        size += value.byteLength;
        if (size > budget) return null;
        text += decoder.decode(value, { stream: true });
      }
      return null;
    } finally {
      signal.removeEventListener('abort', cancelRead);
      cancelRead();
      reader.releaseLock();
    }
  }
  async function matchesRequest(url: URL, request: Request) {
    try {
      const text = await readText(request.clone().body, 65536);
      return text !== null && matches(url, text);
    } catch { return false; }
  }
  async function copy(response: Response, matched: boolean | Promise<boolean>) {
    if (!matched || signal.aborted) return;
    let body: ReadableStream<Uint8Array> | undefined;
    try {
      // 在网站读取原响应前保留副本，确认请求匹配后才读取正文。
      if (target(response.url) && !response.redirected && response.ok &&
          /^application\/json\b/i.test(response.headers.get('content-type') || '') &&
          !(Number(response.headers.get('content-length')) > limit)) body = response.clone().body;
      if (!(matched === true || await matched) || signal.aborted) return;
      const text = body ? await readText(body, limit) : '';
      finish(text === null ? 0 : response.status, text ?? '');
    } catch {
      if (await matched) finish(0, '');
    } finally {
      if (body && !body.locked) void body.cancel().catch(() => {});
    }
  }
  function observeFetch(input: RequestInfo | URL, init?: RequestInit) {
    const request = input instanceof Request ? input : null;
    const url = target(request ? request.url : input as string | URL);
    let matched: boolean | Promise<boolean> = false;
    if (url && !signal.aborted) {
      if (request?.body && init?.body == null) {
        matched = matchesRequest(url, request).then((result) => {
          matched = result;
          return result;
        });
      } else matched = matches(url, init?.body);
    }
    const result = originalFetch.call(window, input, init);
    if (matched) void result.then((response) => copy(response, matched), async () => {
      if (await matched) finish(0, '');
    });
    return result;
  }
  function open(this: XMLHttpRequest, method: string, raw: string | URL) {
    targets.delete(this);
    const url = target(raw);
    if (url) targets.set(this, url);
    return originalOpen.apply(this, arguments);
  }
  function send(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const url = targets.get(this);
    if (url && !signal.aborted && matches(url, body)) {
      this.addEventListener('loadend', (event) => {
        try {
          if (!event.isTrusted || signal.aborted) return;
          if (!target(this.responseURL) || this.status !== 200 ||
              !/^application\/json\b/i.test(this.getResponseHeader('content-type') || '')) return finish(this.status, '');
          if (!event.loaded || event.loaded > limit || Number(this.getResponseHeader('content-length')) > limit)
            return finish(0, '');
          const text = this.responseType === 'json' ? JSON.stringify(this.response) : this.responseText;
          if (typeof text !== 'string' || text.length > limit || new TextEncoder().encode(text).length > limit)
            return finish(0, '');
          finish(this.status, text);
        } catch { finish(0, ''); }
      }, { once: true, signal });
    }
    return originalSend.apply(this, arguments);
  }
  window.fetch = observeFetch;
  XMLHttpRequest.prototype.open = open;
  XMLHttpRequest.prototype.send = send;
  window.addEventListener('pagehide', cancel, { once: true });
}
observeSearch();
