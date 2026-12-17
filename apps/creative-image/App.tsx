import { useEffect, useRef, useState } from 'react';
import { browserPermissions } from '@kernel/browser';
import { startBrowserDownload } from '@kernel/downloads';
import { openImageResult, taskClient } from '@webos/runtime-sdk/client';
import { pastedImages, referenceImages } from './src/reference-images';
import { appId } from './src/definition';
import type { Command, ImageJob, Reference, Settings } from './src/types';

const client = taskClient<Command, { jobs?: ImageJob[]; error?: string }>(appId);
const models = [
  ['gpt-image-2', 'GPT Image 2'], ['nano-banana-pro', 'Nano Banana Pro'], ['nano-banana-2', 'Nano Banana 2'],
  ['seedream5-pro', 'Seedream 5.0 Pro'], ['seedream5-lite', 'Seedream 5.0 Lite'],
] as const;
const initial: Settings = { mode: 'text_to_image', model: 'gpt-image-2', imagePrompt: '', aspectRatio: '1:1', imageCount: '1' };

export default function CreativeImage() {
  const [settings, setSettings] = useState(initial);
  const [references, setReferences] = useState<Reference[]>([]);
  const referenceList = useRef<Reference[]>([]);
  const [jobs, setJobs] = useState<ImageJob[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(0);
  const [error, setError] = useState('');
  async function send(command: Command) {
    const response = await client.send(command);
    if (response?.error) throw new Error(response.error);
    return response;
  }
  async function refresh() { const response = await send({ type: 'read' }); setJobs(response?.jobs ?? []); }
  async function download(url: string) {
    try { await startBrowserDownload(url); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  useEffect(() => {
    const update = () => { void refresh().catch(e => setError(e.message)); };
    update();
    return client.subscribe(update);
  }, []);
  async function addFiles(files: File[]) {
    if (!files.length) return;
    setReading(count => count + 1);
    try {
      setError('');
      if (referenceList.current.length + files.length > 10) throw new Error('最多十张参考图。');
      const images = await referenceImages(files);
      if (referenceList.current.length + images.length > 10) throw new Error('最多十张参考图。');
      referenceList.current = [...referenceList.current, ...images];
      setReferences(referenceList.current);
      setSettings(previous => ({ ...previous, mode: 'image_to_image' }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setReading(count => count - 1); }
  }
  async function start() {
    setBusy(true); setError('');
    try {
      if (!await browserPermissions.requestOrigins(['https://tec-creative.tec-do.cn/*'])) throw new Error('需要授权网站访问权限。');
      await send({ type: 'start', settings, references: settings.mode === 'image_to_image' ? references : [], consent });
      setConsent(false); referenceList.current = []; setReferences([]); await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <main style={{ padding: 20, overflow: 'auto', height: '100%' }}
    onPaste={event => { const files = pastedImages(event.clipboardData); if (files.length) { event.preventDefault(); void addFiles(files); } }}>
    <h2>AI 生图</h2>
    <p tabIndex={0} role="group" aria-label="粘贴参考图" style={{ border: '1px dashed', padding: 10 }}>
      聚焦此处后按 Ctrl+V 粘贴系统剪贴板图片，自动加入图生图参考图。</p>
    <p><label>模式 <select value={settings.mode} onChange={e => setSettings({ ...settings, mode: e.target.value as Settings['mode'] })}>
      <option value="text_to_image">文生图</option><option value="image_to_image">图生图</option>
    </select></label></p>
    <p><label>模型 <select value={settings.model} onChange={e => setSettings({ ...settings,
      model: e.target.value as Settings['model'], imageCount: '1', aspectRatio: '1:1' })}>
      {models.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label></p>
    <p><label>提示词<textarea style={{ display: 'block', width: '100%', minHeight: 110 }} maxLength={3000}
      value={settings.imagePrompt} onChange={e => setSettings({ ...settings, imagePrompt: e.target.value })} /></label></p>
    {settings.mode === 'image_to_image' && <section>
      <label>参考图 <input type="file" accept="image/png,image/jpeg" multiple
        onChange={e => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} /></label>
      {references.map((r, i) => <span key={i}><img alt="参考图" src={'data:' + r.type + ';base64,' + r.base64} width={64} />
        <button onClick={() => { referenceList.current = referenceList.current.filter((_, n) => n !== i); setReferences(referenceList.current); }}>移除</button></span>)}
    </section>}
    <p><label>比例 <select value={settings.aspectRatio} onChange={e => setSettings({ ...settings, aspectRatio: e.target.value as Settings['aspectRatio'] })}>
      {['1:1', '16:9', '4:3', '2:3', '3:2', '3:4', '9:16', ...(settings.model.startsWith('nano-banana') ? ['21:9'] : [])]
        .map(v => <option key={v}>{v}</option>)}
    </select></label>　<label>数量 <select value={settings.imageCount}
      onChange={e => setSettings({ ...settings, imageCount: e.target.value as Settings['imageCount'] })}>
      {(settings.model.startsWith('nano-banana') ? ['1'] : ['1', '2', '3']).map(v => <option key={v}>{v}</option>)}
    </select></label></p>
    <p><label><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
      我授权上传参考图并使用网站积分生成图片。</label></p>
    <button disabled={busy || reading > 0 || !consent || !settings.imagePrompt.trim() || settings.mode === 'image_to_image' && !references.length}
      onClick={() => void start()}>生成图片</button>
    {error && <p role="alert">{error}</p>}
    <h3>生成记录</h3>
    {jobs.map(job => <section key={job.id}><p>{job.settings.imagePrompt} · {
      ({ uploading: '上传中', submitting: '提交中', waiting: '生成中', done: '完成', paused: '已暂停', failed: '失败' })[job.stage]}</p>
      {job.error && <p>{job.error}</p>}
      {job.stage === 'paused' && job.remoteId && <button onClick={() => void send({ type: 'recover', id: job.id })
        .then(refresh).catch(e => setError(e.message))}>恢复查询</button>}
      {job.images?.map((url, i) => <span key={i}>
        <button onClick={() => void openImageResult(url).catch(e => setError(e.message))}>打开成品 {i + 1}</button>
        <button onClick={() => void download(url)}>下载</button>
      </span>)}
    </section>)}
  </main>;
}
