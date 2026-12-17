import { origin } from './validate';
import { uploadReference, submitImage, readImageTask, type TecRequest } from './client';
import { models, ratios } from './protocol';
import type { ImageGenerationModel } from '@webos/driver-sdk/creative-image';

const titles = ['GPT Image 2', 'Nano Banana Pro', 'Nano Banana 2', 'Seedream 5.0 Pro', 'Seedream 5.0 Lite'];
const modelOptions: ImageGenerationModel[] = models.map((id, index) => ({ id, title: titles[index],
  ratios: id.startsWith('nano-banana') ? [...ratios, '21:9'] : ratios,
  counts: id.startsWith('nano-banana') ? ['1'] : ['1', '2', '3'] }));

const request: TecRequest = async (operation, payload, signal) => {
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
  return requestImageNetwork('tec-creative', operation, payload);
};

export const services = {
  'images.generate.v1': {
    origins: [origin + '/*'],
    models: modelOptions,
    uploadReference: (file: File, signal: AbortSignal, checkpoint: () => Promise<void>) =>
      uploadReference(file, request, signal, checkpoint),
    submitImage: (settings: Parameters<typeof submitImage>[0], signal: AbortSignal,
      beforeSubmit: () => Promise<void>, saveId: (id: string) => Promise<void>) =>
      submitImage(settings, request, signal, beforeSubmit, saveId),
    readImageTask: (id: string, signal: AbortSignal) => readImageTask(id, request, signal),
  },
};
