import SparkMD5 from 'spark-md5';
import { taskBody, taskResult, uploadInit, type ImageSettings } from './protocol';

// 传输由宿主提供；只允许下列固定操作，宿主负责登录态和权限校验。
export type TecRequest = (operation: 'upload-init' | 'upload-chunk' | 'upload-complete' | 'submit' | 'status',
  payload: unknown, signal: AbortSignal) => Promise<{ code: number; data: any }>;

function data(reply: { code: number; data: any }) {
  if (reply.code !== 0 || reply.data == null) throw new Error('网站请求失败或未返回数据。');
  return reply.data;
}

export async function uploadReference(file: File, request: TecRequest, signal: AbortSignal,
  checkpoint: () => Promise<void>) {
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5 * 1024 * 1024 || !file.size)
    throw new Error('参考图须为不超过 5 MB 的 JPEG 或 PNG。');
  signal.throwIfAborted();
  const bytes = await file.arrayBuffer();
  const init = uploadInit(file.name, file.size, SparkMD5.ArrayBuffer.hash(bytes));
  await checkpoint();
  signal.throwIfAborted();
  const { uploadId } = data(await request('upload-init', init, signal));
  if (typeof uploadId !== 'string' && typeof uploadId !== 'number') throw new Error('未确认上传编号。');
  for (let index = 0; index < init.chunkTotal; index++) {
    const form = new FormData();
    form.append('chunkContent', new Blob([bytes.slice(index * init.chunkSize, (index + 1) * init.chunkSize)], { type: file.type }), file.name);
    form.append('chunkIndex', String(index + 1));
    form.append('uploadId', String(uploadId));
    signal.throwIfAborted();
    const reply = await request('upload-chunk', form, signal);
    if (reply.code !== 0) throw new Error('图片分片上传失败。');
  }
  const result = data(await request('upload-complete', { uploadId }, signal));
  const url = new URL(result.url || result.ossUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('上传结果地址无效。');
  return url.href;
}

// 检查点必须先持久化为“提交中”。请求异常时由上层暂停，禁止自动重发。
export async function submitImage(settings: ImageSettings, request: TecRequest, signal: AbortSignal,
  beforeSubmit: () => Promise<void>, saveId: (id: string) => Promise<void>) {
  const body = taskBody(settings);
  signal.throwIfAborted();
  await beforeSubmit();
  signal.throwIfAborted();
  const result = data(await request('submit', body, signal));
  if (result.id == null || !/^[\w-]{1,128}$/.test(String(result.id))) throw new Error('无法确认提交编号，请暂停核对。');
  const id = String(result.id);
  await saveId(id);
  return id;
}

// 恢复只查询已保存的编号。
export async function readImageTask(id: string, request: TecRequest, signal: AbortSignal) {
  if (!/^[\w-]{1,128}$/.test(id)) throw new Error('任务编号无效。');
  signal.throwIfAborted();
  return taskResult(data(await request('status', { id }, signal)));
}
