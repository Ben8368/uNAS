import { origin } from './validate';
import { uploadReference, submitImage, readImageTask, type TecRequest } from './client';
import { models, ratios } from './protocol';
import type { ImageGenerationModel } from '@webos/driver-sdk/creative-image';

const titles = ['GPT Image 2', 'Nano Banana Pro', 'Nano Banana 2', 'Seedream 5.0 Pro', 'Seedream 5.0 Lite'];
const modelOptions: ImageGenerationModel[] = models.map((id, index) => ({ id, title: titles[index],
  ratios: id.startsWith('nano-banana') ? [...ratios, '21:9'] : ratios,
  counts: id.startsWith('nano-banana') ? ['1'] : ['1', '2', '3'] }));

const requestFor = (account: string): TecRequest => async (operation, payload, signal) => {
  signal.throwIfAborted();
  if (operation === 'upload-chunk') {
    const form = payload as FormData;
    const bytes = new Uint8Array(await (form.get('chunkContent') as Blob).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    payload = { uploadId: form.get('uploadId'), index: Number(form.get('chunkIndex')), base64: btoa(binary) };
  }
  signal.throwIfAborted();
  // 请求发出后即使取消，也必须让调用方保存已返回的任务编号。
  const { requestImageNetwork } = await import('@webos/runtime-sdk/boot');
  return requestImageNetwork('tec-creative', operation, payload, account);
};

async function readAccount(): Promise<string> {
  const { requestImageNetwork } = await import('@webos/runtime-sdk/boot');
  const reply = await requestImageNetwork('tec-creative', 'profile', null);
  if (reply?.code !== 0 || typeof reply.data?.id !== 'string') throw new Error('未确认登录的网站账号。');
  return reply.data.id;
}

export const services = {
  'images.generate.v1': {
    origins: [origin + '/*'],
    models: modelOptions,
    readAccount,
    uploadReference: (file: File, signal: AbortSignal, checkpoint: () => Promise<void>, account: string) =>
      uploadReference(file, requestFor(account), signal, checkpoint),
    submitImage: (settings: Parameters<typeof submitImage>[0], signal: AbortSignal,
      beforeSubmit: () => Promise<void>, saveId: (id: string) => Promise<void>, account: string) =>
      submitImage(settings, requestFor(account), signal, beforeSubmit, saveId),
    readImageTask: (id: string, signal: AbortSignal, account: string) => readImageTask(id, requestFor(account), signal),
  },
};
