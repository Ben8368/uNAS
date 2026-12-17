import type { ImageFile } from '@webos/driver-sdk/page';
import type { Artifact } from '@kernel/protocol';
import type { Job, Generation } from './state';
import type { TaskServices } from './executor';
import type { getLocationWorkflow } from './application';
import { generationDriver, resolveSelection } from './drivers';

type Save = (patch: Partial<Job>) => Promise<void>;
export type SaveGenerationReceipt = (index: number, submissionId: string, remoteId: string) => Promise<void>;
type Workflow = Awaited<ReturnType<typeof getLocationWorkflow>>;
type Generator = ReturnType<typeof generationDriver>;

function bytes(image: ImageFile) { return Uint8Array.from(atob(image.base64), c => c.charCodeAt(0)); }

export async function generationImage(image: ImageFile, index: number): Promise<ImageFile> {
  const data = bytes(image);
  if (!data.length || data.length > 8 * 1024 * 1024) throw new Error('参考图大小无效。');
  let type = image.type, output = data;
  if (!['image/png', 'image/jpeg'].includes(type) || data.length > 5 * 1024 * 1024) {
    const bitmap = await createImageBitmap(new Blob([data], { type }));
    try {
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
      output = new Uint8Array(await blob.arrayBuffer()); type = blob.type;
    } finally { bitmap.close(); }
  }
  if (!['image/png', 'image/jpeg'].includes(type) || output.length > 5 * 1024 * 1024) throw new Error('参考图转换后仍不符合上传要求。');
  let binary = '';
  for (let i = 0; i < output.length; i += 32768) binary += String.fromCharCode(...output.subarray(i, i + 32768));
  return { name: `image_${index + 1}.${type === 'image/png' ? 'png' : 'jpg'}`, type, base64: btoa(binary) };
}

export async function imageHash(image: ImageFile) {
  const digest = await crypto.subtle.digest('SHA-256', bytes(image));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

async function authorize(job: Job, services: TaskServices, workflow: Workflow, driver: Generator, artifact: Artifact) {
  if (!artifact || !job.core) throw new Error('缺少原生图驱动或 Core 授权。');
  await services.getLocationWorkflow(workflow.artifact);
  await services.getSiteAdapter(driver, artifact);
  await services.requireSitePermissions(driver.service.origins);
  await services.assertCoreReady(job.core);
}

// 应用决定输入图片；生图阶段只处理指定图片并核对摘要。
export async function generateImages(job: Job, indices: number[], save: Save, signal: AbortSignal, services: TaskServices,
  workflow: Workflow, driver: Generator, artifact: Artifact, saveReceipt: SaveGenerationReceipt,
  supplied?: ImageFile[], sourceArtifact?: Artifact) {
  const selection = job.selection?.generation;
  await save({ phase: 'generation-check' });
  if (!selection || !job.imageHashes || job.imageHashes.length !== job.sources.length) throw new Error('缺少已鉴定图片的摘要。');
  if (!job.generationAccount) throw new Error('缺少原任务的网站账号，请在网站核对任务。');
  await authorize(job, services, workflow, driver, artifact);
  if (new Set(indices).size !== indices.length || indices.some(index => !Number.isInteger(index) || index < 0 || index >= job.sources.length))
    throw new Error('生图输入图片编号无效。');
  const generations: Generation[] = indices.map(index => ({ index: index + 1, stage: 'planned' }));
  await save({ generations });
  if (!indices.length) { await save({ status: 'done', phase: '' }); return; }
  const search = resolveSelection(job.selection).search;
  if (!sourceArtifact) throw new Error('缺少原任务固定的物料来源驱动。');
  for (const [position, index] of indices.entries()) {
    signal.throwIfAborted();
    await services.getSiteAdapter(search, sourceArtifact);
    await services.requireSitePermissions(search.service.origins);
    const image = supplied?.[index] ?? await generationImage(await (services.readImage ?? search.service.readImage)(job.sources[index], index, signal), index);
    if (await imageHash(image) !== job.imageHashes[index]) throw new Error(`图片 ${index + 1} 与鉴定时的内容不一致。`);
    const update = async (patch: Partial<Generation>, phase: string) => {
      generations[position] = { ...generations[position], ...patch };
      await save({ generations: generations.map(item => ({ ...item })), phase });
    };
    await authorize(job, services, workflow, driver, artifact);
    await update({ stage: 'uploading' }, 'generation-uploading');
    const file = new File([bytes(image)], image.name, { type: image.type });
    const url = await driver.service.uploadReference(file, signal, async () => {
      await authorize(job, services, workflow, driver, artifact);
      await update({ stage: 'uploading' }, 'generation-uploading');
    }, job.generationAccount);
    const submissionId = crypto.randomUUID();
    await driver.service.submitImage({ ...selection.settings, mode: 'image_to_image', refImages: [url] }, signal, async () => {
      await authorize(job, services, workflow, driver, artifact);
      await update({ stage: 'submitting', submissionId }, 'generation-submitting');
    }, async remoteId => {
      await saveReceipt(index + 1, submissionId, remoteId);
      generations[position] = { ...generations[position], stage: 'waiting', remoteId };
    }, job.generationAccount);
    for (;;) {
      signal.throwIfAborted();
      await authorize(job, services, workflow, driver, artifact);
      const result = await driver.service.readImageTask(generations[position].remoteId, signal, job.generationAccount);
      if (result.state === 'failed') throw new Error(`图片 ${index + 1} 生成失败，请核对网站记录。`);
      if (result.state === 'success') { await update({ stage: 'done', images: result.images }, 'generation-complete'); break; }
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
  await save({ status: 'done', phase: '', error: '', errorCode: undefined });
}

// 这是 AutoOAI 的编排规则，各驱动不依赖此规则。
export function generationInputs(job: Job) {
  const policy = job.selection?.generation?.inputs ?? (job.selection?.filter ? 'matched-high' : 'all');
  if (policy === 'all') return job.sources.map((_, index) => index);
  if (policy !== 'matched-high' || !job.selection?.filter) throw new Error('筛选生图图片需要鉴定结果。');
  return job.results.filter(result => result.result === '匹配' && result.confidence === '高').map(result => result.index - 1);
}

// 恢复只查询已确认的网站编号，绝不重新上传或提交。
export async function recoverGenerations(job: Job, save: Save, signal: AbortSignal, services: TaskServices,
  workflow: Workflow, driver: Generator, artifact: Artifact) {
  if (!job.generations?.length) throw new Error('没有生图记录。');
  const generations = job.generations.map(item => ({ ...item }));
  if (generations.every(item => item.stage === 'done')) {
    await save({ generations, status: 'done', phase: '', error: '', errorCode: undefined });
    return;
  }
  if (!generations.some(item => item.stage === 'waiting' && item.remoteId)) throw new Error('没有可查询的生图编号。');
  if (!job.generationAccount) throw new Error('缺少原任务的网站账号，请在网站核对任务。');
  for (const item of generations) {
    if (item.stage !== 'waiting' || !item.remoteId) continue;
    for (;;) {
      signal.throwIfAborted();
      await authorize(job, services, workflow, driver, artifact);
      const result = await driver.service.readImageTask(item.remoteId, signal, job.generationAccount);
      if (result.state === 'success') { item.stage = 'done'; item.images = result.images; await save({ generations }); break; }
      if (result.state === 'failed') throw new Error('网站报告生成失败，请核对原任务。');
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
  const done = generations.every(item => item.stage === 'done');
  await save({ generations, status: done ? 'done' : 'generation-review', phase: done ? '' : 'generation-review',
    error: done ? '' : '部分任务尚未确认完成，请核对网站记录。' });
}
