// 来自网站工作流配置的字段；提交和上传由调用方通过受限传输执行。
import type { ImageSettings } from '@webos/driver-sdk/creative-image';
export type { ImageSettings } from '@webos/driver-sdk/creative-image';
export const workflowId = 7;
export const models = ['gpt-image-2', 'nano-banana-pro', 'nano-banana-2', 'seedream5-pro', 'seedream5-lite'] as const;
export const ratios = ['1:1', '16:9', '4:3', '2:3', '3:2', '3:4', '9:16'] as const;

export function taskBody(settings: ImageSettings) {
  const { mode, model, imagePrompt, aspectRatio, imageCount, refImages } = settings;
  if (!['text_to_image', 'image_to_image'].includes(mode) || !(models as readonly string[]).includes(model)
    || typeof imagePrompt !== 'string' || !imagePrompt.trim() || imagePrompt.length > 3000
    || !(ratios as readonly string[]).includes(aspectRatio) && !(model.startsWith('nano-banana') && aspectRatio === '21:9')
    || !['1', '2', '3'].includes(imageCount) || model.startsWith('nano-banana') && imageCount !== '1'
    || !Array.isArray(refImages) || refImages.length > 10
    || (mode === 'image_to_image' ? !refImages.length : refImages.length !== 0)
    || refImages.some(value => {
      try { const url = new URL(value); return url.protocol !== 'https:' || Boolean(url.username || url.password); }
      catch { return true; }
    })) throw new Error('生图参数或参考图无效。');
  const inputs: Record<string, { type: string; value: unknown }> = {
    mode: { type: 'radioButtonGroup', value: mode },
    model: { type: 'modelSelect', value: model },
    imagePrompt: { type: 'textarea', value: imagePrompt },
    aspectRatio: { type: 'imageRatioRadioGroup', value: aspectRatio },
    imageCount: { type: 'quantityRadioGroup', value: imageCount },
  };
  if (mode === 'image_to_image') inputs.refImages = { type: 'multipleUploadImg', value: refImages };
  return { inputs, workflowId };
}

export function uploadInit(name: string, size: number, md5: string) {
  if (!/^[^/\\]{1,255}\.(png|jpe?g)$/i.test(name) || !Number.isSafeInteger(size)
    || size < 1 || size > 5 * 1024 * 1024 || !/^[a-f0-9]{32}$/.test(md5)) throw new Error('参考图格式或大小无效。');
  const chunkSize = 1024 * 1024;
  return { fileName: name, fileMd5: md5, fileSize: size, chunkSize, chunkTotal: Math.ceil(size / chunkSize), workflowId };
}

// 只有明确成功且含成品地址的任务才可交付；其余状态由调度器处理。
export function taskResult(value: any) {
  const status = value?.status;
  if ([-1, 1, 2, 5].includes(status)) return { state: 'pending' as const };
  if ([0, 4].includes(status)) return { state: 'failed' as const };
  if (status !== 3 || !Array.isArray(value.outputs)) throw new Error('无法确认生图任务状态。');
  const images: string[] = value.outputs.filter((item: any) => item?.type === 'image').map((item: any) => {
    const url = new URL(item.value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('成品图片地址无效。');
    return url.href;
  });
  if (!images.length) throw new Error('任务已完成但未确认成品图片。');
  return { state: 'success' as const, images };
}
