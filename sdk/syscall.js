'use strict';

function runApp(main) {
  let id = 0;
  const pending = new Map();
  function syscall(method, input = {}) {
    if (id >= 8) return Promise.reject(new Error('应用调用次数已达上限。'));
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      self.postMessage({ type: 'request', requestId, method, version: 1, input });
    });
  }
  let started = false;
  self.onmessage = async ({ data }) => {
    if (data?.type === 'response') {
      const request = pending.get(data.requestId);
      if (!request) return;
      pending.delete(data.requestId);
      if (data.error) request.reject(new Error('未授权或参数无效。'));
      else request.resolve(data.value);
    } else if (data?.type === 'start' && !started) {
      started = true;
      try {
        const { title, rows } = await main({ syscall });
        self.postMessage({ type: 'result', title, rows });
      } catch (error) {
        self.postMessage({ type: 'error', message: String(error) });
      }
    }
  };
}
