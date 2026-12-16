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
  const state = { status: 0, text: '', ready: false };
  const slot = Symbol.for(key);
  if (window[slot]) return;
  Object.defineProperty(window, slot, { configurable: true, value: state });
  const stop = () => {
    if (window.fetch === observeFetch) window.fetch = originalFetch;
    if (XMLHttpRequest.prototype.open === open) XMLHttpRequest.prototype.open = originalOpen;
    if (XMLHttpRequest.prototype.send === send) XMLHttpRequest.prototype.send = originalSend;
  };
  const timer = setTimeout(() => finish(0, ''), 45000);
  function finish(status: number, text: string) {
    if (state.ready) return;
    clearTimeout(timer);
    stop();
    state.status = status;
    state.text = text.length <= limit ? text : '';
    state.ready = true;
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
  async function copy(response: Response) {
    try {
      if (!target(response.url) || response.redirected || !response.ok ||
          !/^application\/json\b/i.test(response.headers.get('content-type') || '') ||
          Number(response.headers.get('content-length')) > limit) return finish(response.status, '');
      const reader = response.clone().body.getReader();
      const decoder = new TextDecoder();
      let size = 0, text = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          void reader.cancel();
          return finish(0, '');
        }
        text += decoder.decode(value, { stream: true });
      }
      finish(response.status, text + decoder.decode());
    } catch { finish(0, ''); }
  }
  function observeFetch(input: RequestInfo | URL, init?: RequestInit) {
    const url = target(input instanceof Request ? input.url : input);
    const result = originalFetch.call(window, input, init);
    if (url && !state.ready && matches(url, init?.body)) void result.then(copy, () => finish(0, ''));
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
    if (url && !state.ready && matches(url, body)) {
      this.addEventListener('loadend', () => {
        try {
          if (!target(this.responseURL) || this.status !== 200 ||
              !/^application\/json\b/i.test(this.getResponseHeader('content-type') || '')) return finish(this.status, '');
          if (Number(this.getResponseHeader('content-length')) > limit) return finish(0, '');
          finish(this.status, this.responseType === 'json' ? JSON.stringify(this.response) : this.responseText);
        } catch { finish(0, ''); }
      }, { once: true });
    }
    return originalSend.apply(this, arguments);
  }
  window.fetch = observeFetch;
  XMLHttpRequest.prototype.open = open;
  XMLHttpRequest.prototype.send = send;
  window.addEventListener('pagehide', () => finish(0, ''), { once: true });
}
observeSearch();
