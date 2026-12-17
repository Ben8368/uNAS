import { executeTopFrame } from './browser';

// 网络路由来自签名系统镜像的驱动清单。
export type NetworkConfig = { page: string; modulePattern: string; clientExport: string; clientBasePath: string; routes: Record<string, string> };
export async function imageNetworkRequest(config: NetworkConfig, operation: string, payload: any, account?: string) {
  const routes = config.routes;
  if (!Object.hasOwn(routes, operation)) throw new Error('未知生图操作。');
  if (!Object.hasOwn(routes, 'profile') || (operation !== 'profile'
    && (typeof account !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(account))))
    throw new Error('缺少原任务的网站账号，无法安全继续。');
  let path = routes[operation];
  if (operation === 'status') {
    if (!/^[\w-]{1,128}$/.test(payload?.id ?? '')) throw new Error('任务编号无效。');
    path += '?id=' + encodeURIComponent(payload.id);
  } else if (operation === 'upload-chunk') {
    if (!/^[\w-]{1,128}$/.test(payload?.uploadId ?? '') || !Number.isInteger(payload?.index)
      || payload.index < 1 || payload.index > 5 || typeof payload.base64 !== 'string'
      || payload.base64.length > 1400000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.base64))
      throw new Error('上传分片无效。');
  } else {
    if (operation === 'upload-init' && (!/^[^/\\]{1,255}\.(png|jpe?g)$/i.test(payload?.fileName ?? '')
      || !/^[a-f0-9]{32}$/.test(payload?.fileMd5 ?? '') || !Number.isSafeInteger(payload?.fileSize)
      || payload.fileSize < 1 || payload.fileSize > 5 * 1024 * 1024 || payload.chunkSize !== 1048576
      || payload.chunkTotal !== Math.ceil(payload.fileSize / 1048576) || !Number.isSafeInteger(payload.workflowId) || payload.workflowId < 1))
      throw new Error('上传参数无效。');
    if (operation === 'upload-complete' && !/^[\w-]{1,128}$/.test(payload?.uploadId ?? ''))
      throw new Error('上传编号无效。');
    if (operation === 'submit') {
      const inputs = payload?.inputs;
      const types = { mode: 'radioButtonGroup', model: 'modelSelect', imagePrompt: 'textarea',
        aspectRatio: 'imageRatioRadioGroup', imageCount: 'quantityRadioGroup', refImages: 'multipleUploadImg' };
      if (!Number.isSafeInteger(payload?.workflowId) || payload.workflowId < 1 || !inputs || Object.keys(inputs).some(k => !Object.hasOwn(types, k))
        || Object.entries(types).some(([key, type]) => key !== 'refImages' && inputs[key]?.type !== type)
        || !['text_to_image', 'image_to_image'].includes(inputs.mode.value)
        || typeof inputs.model.value !== 'string' || !/^[\w-]{1,80}$/.test(inputs.model.value)
        || typeof inputs.imagePrompt.value !== 'string' || !inputs.imagePrompt.value.trim() || inputs.imagePrompt.value.length > 3000
        || !['1:1', '16:9', '4:3', '2:3', '3:2', '3:4', '9:16', '21:9'].includes(inputs.aspectRatio.value)
        || !['1', '2', '3'].includes(inputs.imageCount.value)
        || (inputs.mode.value === 'image_to_image' ? inputs.refImages?.type !== types.refImages
          || !Array.isArray(inputs.refImages.value) || !inputs.refImages.value.length || inputs.refImages.value.length > 10
          || inputs.refImages.value.some((v: unknown) => { try { const u = new URL(String(v)); return u.protocol !== 'https:' || !!u.username || !!u.password; } catch { return true; } })
          : inputs.refImages !== undefined)) throw new Error('生图参数无效。');
    }
  }
  // 网站自身的 HTTP 客户端处理登录态。
  const address = config.page;
  const tab = await chrome.tabs.create({ url: address, active: false });
  try {
    const deadline = Date.now() + 25000;
    let current = await chrome.tabs.get(tab.id);
    while (current.status !== 'complete' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 300));
      current = await chrome.tabs.get(tab.id);
    }
    if (current.status !== 'complete' || current.url !== address || current.active || current.pinned
      || current.pendingUrl && current.pendingUrl !== address) throw new Error('生图页面未就绪或登录已失效。');
    const { result: reply } = await executeTopFrame({ tabId: tab.id }, 'MAIN', async (address, path, operation, payload, modulePattern, clientExport, profilePath, account) => {
      if (location.href !== address) throw new Error('生图页面已变化。');
      const modules = performance.getEntriesByType('resource').map(entry => new URL(entry.name))
        .filter(url => url.origin === location.origin && new RegExp(modulePattern).test(url.pathname));
      const moduleUrl = modules.at(-1)?.href;
      if (!moduleUrl) throw new Error('网站 HTTP 客户端未加载。');
      const client = (await import(moduleUrl))[clientExport];
      if (!client || typeof client.get !== 'function' || typeof client.post !== 'function')
        throw new Error('网站 HTTP 客户端已变化。');
      const profile = await client.get(profilePath).catch(() => null);
      const id = profile?.data?.id;
      const identity = (typeof id === 'string' || Number.isSafeInteger(id)) ? String(id) : '';
      if (profile?.code !== 0 || !/^[A-Za-z0-9_-]{1,128}$/.test(identity) || identity === '0')
        throw new Error('未确认登录的网站账号。');
      if (operation === 'profile') return { code: 0, data: { id: identity } };
      if (identity !== account) throw new Error('网站账号已切换，请使用原账号。');
      let data = payload;
      if (operation === 'upload-chunk') {
        const bytes = Uint8Array.from(atob(payload.base64), c => c.charCodeAt(0));
        const form = new FormData();
        form.append('chunkContent', new Blob([bytes]), 'chunk');
        form.append('chunkIndex', String(payload.index));
        form.append('uploadId', payload.uploadId);
        data = form;
      }
      try {
        const response = operation === 'status' ? await client.get(path) : await client.post(path, data);
        const text = JSON.stringify(response);
        if (text.length > 2 * 1024 * 1024) throw new Error('网站响应过大。');
        return JSON.parse(text);
      } catch {
        throw new Error('网站请求失败，请检查登录状态和任务记录。');
      }
    }, [address, path.slice(config.clientBasePath.length), operation, operation === 'status' ? null : payload ?? null, config.modulePattern, config.clientExport,
      routes.profile.slice(config.clientBasePath.length), account ?? null]);
    const result = reply;
    if (typeof result?.code !== 'number') throw new Error('网站响应格式异常。');
    return result;
  } finally {
    try {
      const current = await chrome.tabs.get(tab.id);
      if (!current.active && !current.pinned && current.url === address && (!current.pendingUrl || current.pendingUrl === address))
        await chrome.tabs.remove(tab.id);
    } catch { }
  }
}
