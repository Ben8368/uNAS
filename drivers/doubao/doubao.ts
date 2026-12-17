// 页面操作由宿主转换为经过授权的网络请求和只读状态检查。
export async function doubaoPage(_action?: string, _config?: any, _payload?: any): Promise<any> {
  throw new Error('豆包操作须通过宿主执行。');
}

Object.assign(doubaoPage, { async operation(call,action,config,payload) {
  const url = new URL((await call('read-url')).result);
  if (url.origin !== 'https://www.doubao.com' || !/^\/chat(?:\/[\w-]+)?\/?$/.test(url.pathname)
    || payload.expectedPath && url.pathname !== payload.expectedPath) throw new Error('豆包会话已切换。');
  const input = {
    url:url.href, readText:action === 'reply' ? payload.token : undefined,
    guards:['[role="dialog"], [class*="captcha"], [id*="captcha"]','button,[role="button"]'],
    form:{ ...config, exclude:'nav,aside', controls:'button,[role="button"]', minSize:35,
      removeLabels:['删除附件','移除附件','移除图片','删除图片','remove attachment','remove image'],
      attachLabels:['上传附件','添加附件','上传图片','添加图片','attach file','upload image'],
      busySelector:'[role="progressbar"], [aria-busy="true"], [class*="uploading"], [class*="upload-loading"]',
      busyLabels:['上传中','正在上传','上传失败'] },
  };
  async function snapshot() {
    const {result} = await call('read',input);
    if (/登录|验证码|安全验证|人机验证|captcha/i.test(JSON.stringify(result.guards[0]))
      || result.guards[1].some(([label]) => /^(登录|立即登录)$/.test(label.trim()))
      || /操作过于频繁|请求过于频繁|今日使用次数已达上限|请完成安全验证/.test(result.body.slice(-1800))) {
      throw new Error('豆包要求登录或安全验证，请手动处理。');
    }
    return result;
  }
  let state = await snapshot();
  if (action === 'reply') return { result:{ text:state.content || state.body, url:state.url, composerText:state.draft } };
  if (state.missing === 'mode') return { result:{ready:false,selectorMissing:'请切换到普通对话模式。'} };
  if (state.missing) return { result:{ready:false,selectorMissing:'未识别到豆包聊天输入区和发送按钮。'} };
  if (action === 'inspect') return { result:{ ...state, ready:true } };
  const perform = async op => {
    const {result} = await call(op,{ ...input, expected:state, required:5, files:op === 'upload' || op === 'paste' ? payload.files : undefined, value:payload.prompt });
    if (!result?.ok) throw new Error(result?.error || '页面状态不明确，已停止。');
  };
  if (action === 'paste') {
    if (state.count || state.busy || state.draft?.trim() || payload.files?.length !== 5)
      throw new Error('豆包输入区非空、忙碌或图片不足，已停止粘贴。');
    await perform('paste');
    return { result:{ triggered:true } };
  }
  if (action === 'upload') {
    if (!state.file && config.uploadInput) throw new Error('未找到多图上传控件。');
    if (!state.file) { await perform('attach'); await new Promise(r => setTimeout(r,500)); state = await snapshot(); }
    if (!state.file || payload.files.length !== 5) throw new Error('未发现支持多图的豆包上传控件或附件不足。');
    await perform('upload');
    return { result:{ triggered:true } };
  }
  if (!['send','fill'].includes(action) || !payload.prompt.includes(payload.token)) throw new Error('核验编号不匹配。');
  await perform(action);
  return { result:{ clicked:action === 'send',filled:action === 'fill' } };
} });
