export type ImageSettings = {
  mode: 'text_to_image' | 'image_to_image';
  model: string;
  imagePrompt: string;
  aspectRatio: string;
  imageCount: string;
  refImages: string[];
};

// 生成驱动提供可供应用选择的模型及其参数。
export type ImageGenerationModel = { id: string; title: string; ratios: readonly string[]; counts: readonly string[] };

export function validateGenerationSettings(settings: Pick<ImageSettings, 'model' | 'imagePrompt' | 'aspectRatio' | 'imageCount'>,
  models: readonly ImageGenerationModel[]) {
  const model = models.find(item => item.id === settings?.model);
  if (!model || typeof settings.imagePrompt !== 'string' || !settings.imagePrompt.trim() || settings.imagePrompt.length > 3000
    || !model.ratios.includes(settings.aspectRatio) || !model.counts.includes(settings.imageCount))
    throw new Error('生图模型、提示词或输出参数无效。');
  return model;
}
