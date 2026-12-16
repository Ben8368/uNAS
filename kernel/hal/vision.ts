// 仅在任务页的主世界执行固定操作。站点选择器由驱动提供。
export function imageAction(action: string, input: any) {
  if (location.protocol !== 'https:' || location.href !== input.url
    || !/^\/chat\/?$/.test(location.pathname) || !['uploads', 'request'].includes(action)) {
    throw new Error('图片任务页面已变化。');
  }
  const { editor, composer, attachments, send, mode, modeLabel, busySelector } = input.form;
  const root = document.querySelector<HTMLElement>(composer);
  const field = root?.querySelector<HTMLElement>(editor);
  const button = root?.querySelector<HTMLButtonElement>(send);
  const cards = Array.from(root?.querySelectorAll<HTMLElement>(attachments) ?? []);
  if (!root || !field || (field instanceof HTMLTextAreaElement ? field.value : field.innerText).trim()
    || root.querySelector<HTMLElement>(mode)?.innerText.trim() !== modeLabel) {
    throw new Error('对话模式或草稿已变化，已停止。');
  }
  if (cards.length !== 5 || !button || button.disabled || button.getAttribute('aria-disabled') === 'true'
    || root.querySelector(busySelector) || !button.getBoundingClientRect().width) throw new Error('五张图片尚未就绪。');

  // 预览是本地 blob 地址。仅匹配卡片对应的图片上传结果，不从页面提取其他数据。
  const images = cards.map((card, index) => {
    const name = input.names[index];
    if (!name || card.getAttribute('aria-label') !== name || card.dataset.kind !== 'image') {
      throw new Error('图片名称或顺序已变化。');
    }
    const key = Object.keys(card).find(k => k.startsWith('__reactFiber$'));
    let node = key && (card as any)[key];
    let state;
    for (let i = 0; node && i < 8; i++, node = node.return) {
      if (!node.memoizedProps?.attachmentState) continue;
      // 上传期间 React 可能已切换到另一棵树。
      let top = node;
      for (let depth = 0; top.return && depth < 256; depth++) top = top.return;
      if (top.return) throw new Error('附件组件层级异常。');
      const active = top.alternate && top.stateNode?.current === top.alternate ? node.alternate : node;
      state = active?.memoizedProps?.attachmentState;
      break;
    }
    if (!state || state.fileName !== name || state.type !== 'image') throw new Error('无法确认图片上传结果。');
    if (state.status === 'Uploading' || state.status === 'PolicyChecking' || state.reviewState === 3) return null;
    if (state.status !== 'Normal' || state.uploadPercent !== 100 || ![undefined, 0, 1].includes(state.reviewState)
      || typeof state.fileKey !== 'string' || !/^[\w./-]{1,512}$/.test(state.fileKey)
      || typeof state.localKey !== 'string' || !state.localKey || state.localKey.length > 256
      || !Number.isSafeInteger(state.size) || state.size <= 0) throw new Error('图片上传失败或资源标识无效。');
    const preview = card.querySelector<HTMLImageElement>('img:not([aria-hidden="true"])');
    const width = state.imageWidth || preview?.naturalWidth;
    const height = state.imageHeight || preview?.naturalHeight;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return null;
    return { name, key: state.fileKey, identifier: state.localKey, size: state.size, width, height };
  });
  if (images.includes(null)) {
    if (action === 'uploads') return { pending: true };
    throw new Error('图片仍在上传。');
  }
  if (new Set(images.map(i => i.key)).size !== 5 || new Set(images.map(i => i.identifier)).size !== 5) {
    throw new Error('图片资源重复。');
  }
  if (action === 'uploads') return { images };

  const { body, token } = input;
  const blocks = body?.messages?.[0]?.content_block;
  const items = blocks?.[0]?.content?.attachment_block?.attachments;
  const text = blocks?.[1]?.content?.text_block?.text;
  if (body?.client_meta?.conversation_id !== '' || body?.option?.need_create_conversation !== true
    || body?.messages?.length !== 1 || blocks?.length !== 2 || blocks[0].block_type !== 10052
    || blocks[1].block_type !== 10000 || !/^LC[A-Za-z0-9]{20}$/.test(token)
    || typeof text !== 'string' || !text.includes(token) || !Array.isArray(items) || items.length !== 5
    || images.some(({ name, key, identifier, size, width, height }, i) => {
      const item = items[i];
      return item?.type !== 1 || item.identifier !== identifier || item.image?.key !== key
        || item.image.image_ori?.width !== width || item.image.image_ori?.height !== height
        || item.name !== name || item.size !== size;
    })) throw new Error('五图请求与上传结果不一致。');

  return fetch('/chat/completion?aid=497858&device_platform=web&language=zh&real_aid=497858&samantha_web=1&version_code=200800', {
    method: 'POST', credentials: 'same-origin', redirect: 'error',
    headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
  }).then(async response => {
    const type = response.headers.get('content-type') || '';
    const result = { status: response.status, type, text: '', interrupted: false };
    if (response.status !== 200 || !/^text\/event-stream(?:;|$)/i.test(type) || !response.body) return result;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    // 中途断流也要把已收到的会话确认交给驱动，供只读恢复。
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        result.text += decoder.decode(value, { stream: true });
        if (result.text.length > 2_000_000) {
          result.interrupted = true;
          await reader.cancel();
          break;
        }
      }
      result.text += decoder.decode();
    } catch {
      result.interrupted = true;
    } finally {
      reader.releaseLock();
    }
    return result;
  });
}
