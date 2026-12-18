import { ImageClipboard } from '@webos/driver-sdk/image-clipboard';
import { assertCoreReady } from '@kernel/wasm';
import { getCorePrompt, parseCoreReply } from './core';
import { getLocationWorkflow, getSiteAdapter } from './application';
import type { Artifact } from '@kernel/protocol';
import * as sites from './sites';
import type { Chat, Job, Settings } from './state';
import type { VisionAdapter, SearchAdapter } from '@webos/driver-sdk/contracts';
import { originalFilter, resolveSelection, type filterDriver, type sourceDriver } from './drivers';
import { generateImages, generationInputs, generationImage, imageHash, type SaveGenerationReceipt } from './generation';
import type { ImageFile } from '@webos/driver-sdk/page';
import { recordDiagnostic } from '@webos/runtime-sdk/diagnostic-writer';

export const taskServices = { ...sites, assertCoreReady, getCorePrompt, parseCoreReply, getLocationWorkflow, getSiteAdapter };
type Vision = ReturnType<typeof filterDriver>;
type Search = ReturnType<typeof sourceDriver>;
export type TaskServices = typeof taskServices & Partial<Pick<Search['service'], 'findCovers' | 'readImage'>
  & Pick<Vision['service'], 'openChat' | 'prepareChat' | 'sendChat' | 'reconnectChat' | 'readChat'>>;
type Checkpoint = (patch: Partial<Job>) => Promise<void>;
type Workflow = Awaited<ReturnType<typeof getLocationWorkflow>>;

export async function recoverReply(job: Job, settings: Settings, save: Checkpoint, signal: AbortSignal, services: TaskServices,
  workflow?: Workflow, adapter?: VisionAdapter, continueGeneration = false) {
  const vision = originalFilter(job);
  adapter ??= vision.service.legacyAdapter;
  const { reconnectChat, readChat, conversationUrl } = { ...vision.service, ...services };
  const chatSettings = { ...vision.service.selectors, ...settings };
  if (job.application && !workflow) throw new Error('缺少原任务的签名应用包。');
  if (!/^LC[A-Za-z0-9]{20}$/.test(job.token)) throw new Error('原任务没有可验证的核验编号。');
  const stableReads = workflow?.definition.workflow.stableReplyReads ?? 3;
  await services.requireSitePermissions(vision.service.origins);
  const core = await services.assertCoreReady(job.core);
  const chat = await reconnectChat(job, signal, chatSettings, adapter);
  await save({ chat, core });
  let previous = '';
  let parsedText = '';
  let repeats = 0;
  const results = await sites.waitFor(async () => {
    const reply = await readChat(chat, chatSettings, adapter, job.token, job.aiUrl);
    const address = conversationUrl(reply.url);
    if (address && address !== job.aiUrl) await save({ aiUrl: address });
    const raw = reply.text || '';
    if (reply.composerText?.includes(job.token) || !raw.includes(job.token)) {
      repeats = 0;
      return { reason: '等待同一核验编号的完整回复' };
    }
    if (!raw.includes(`END_${job.token}`)) {
      repeats = 0;
      return { reason: '等待同一核验编号的完整回复' };
    }
    repeats = raw === previous ? repeats + 1 : 1;
    previous = raw;
    if (repeats < stableReads || parsedText === raw) return { reason: '等待符合格式的稳定回复' };
    parsedText = raw;
    if (workflow) await services.getLocationWorkflow(workflow.artifact);
    const parsed = await services.parseCoreReply(raw, job.token, core);
    return parsed ? { value: parsed } : { reason: '等待符合格式的稳定回复' };
  }, job.replyUntil, `${vision.title}回复`, signal);
  await save({ ...(continueGeneration ? { status: 'running' as const, phase: 'generation-check' }
    : { status: 'done' as const, phase: '' }), results, error: '', errorCode: undefined });
}

export async function executePlace(job: Job, settings: Settings, save: Checkpoint, signal: AbortSignal, services: TaskServices, workflow: Workflow,
  adapters: { images: SearchAdapter; imagesArtifact?: Artifact; vision?: VisionAdapter; visionArtifact?: Artifact; pasteArtifact?: Artifact; generationArtifact?: Artifact },
  saveReceipt: SaveGenerationReceipt) {
  const { search, vision, paste, generation, origins } = resolveSelection(job.selection);
  const { findCovers, readImage } = { ...search.service, ...services };
  const target = vision && { ...vision.service, ...services };
  const searchSettings = { ...search.service.selectors, ...settings };
  const chatSettings = vision && { ...vision.service.selectors, ...settings };
  await services.requireSitePermissions(origins);
  const core = await services.assertCoreReady();
  await save({ core });
  const clipboard = new ImageClipboard(signal);
  const generationImages: ImageFile[] = [];
  let opened: Awaited<ReturnType<TaskServices['openChat']>>;
  let chat: Chat;
  let prompt: string;

  try {
    const steps = vision ? workflow.definition.workflow.start : generation
      ? ['find-covers', 'read-images', 'generate'] : ['find-covers'];
    for (const step of steps) {
      signal.throwIfAborted();
      switch (step) {
        case 'find-covers': {
          await services.getSiteAdapter(search, adapters.imagesArtifact);
          await services.requireSitePermissions(search.service.origins);
          await save({ phase: 'search' });
          const query = [job.place, job.selection.extra].filter(Boolean).join(' ');
          const covers = await findCovers(query, searchSettings, signal, adapters.images);
          if (covers.length !== 5) throw new Error('地点核验需要 5 张有效封面。');
          if (!vision && !generation) {
            await save({ sources: covers, status: 'done', phase: '' });
            return;
          }
          await save({ sources: covers });
          break;
        }
        case 'read-images': {
          await save({ phase: 'images' });
          for (const [index, cover] of job.sources.entries()) {
            let image = await readImage(cover, index, signal).catch(async error => {
              if (!signal.aborted) await recordDiagnostic({ module: search.id, event: 'image-read-failed', level: 'error', code: 'image-download' });
              throw error;
            });
            if (generation) { image = await generationImage(image, index); generationImages.push(image); }
            clipboard.copy(image);
          }
          if (generation) await save({ imageHashes: await Promise.all(generationImages.map(imageHash)) });
          break;
        }
        case 'open-chat':
          opened = await target.openChat(chatSettings, adapters.vision, signal, 'paste');
          chat = opened.chat;
          break;
        case 'build-prompt':
          prompt = await services.getCorePrompt(job.place, job.token, core);
          break;
        case 'prepare-chat':
          await services.getLocationWorkflow(workflow.artifact);
          await services.getSiteAdapter(vision, adapters.visionArtifact);
          await services.getSiteAdapter(paste, adapters.pasteArtifact);
          await services.requireSitePermissions(origins);
          await services.assertCoreReady(core);
          await save({ chat, aiUrl: chat.url, phase: 'uploading' });
          signal.throwIfAborted();
          await clipboard.paste(5, images =>
            target.prepareChat(chat, chatSettings, adapters.vision, images, prompt, job.token, signal,
              paste?.service.pasteImages ?? (() => { throw new Error('缺少图片交接能力。'); })));
          await save({ phase: 'prepared' });
          break;
        case 'submit':
          await services.getLocationWorkflow(workflow.artifact);
          await services.getSiteAdapter(vision, adapters.visionArtifact);
          await services.requireSitePermissions(vision.service.origins);
          await services.assertCoreReady(core);
          await save({ phase: 'sending' });
          signal.throwIfAborted();
          const receipt = await target.sendChat(chat, chatSettings, adapters.vision, job.token, prompt);
          if (!receipt?.address) throw new Error('AI 会话未确认，请核对发送结果。');
          await save({ aiUrl: receipt.address });
          if (!receipt.complete) throw new Error('AI 回复未完整结束，请核对原会话。');
          await save({ phase: 'reply', replyUntil: Date.now() + settings.timeout * 1000 });
          break;
        case 'collect-reply':
          await recoverReply(job, settings, save, signal, services, workflow, adapters.vision, Boolean(generation));
          await opened.release(job.aiUrl, job.chat);
          if (generation) await generateImages(job, generationInputs(job), save, signal, services, workflow, generation,
            adapters.generationArtifact, saveReceipt, generationImages, adapters.imagesArtifact);
          return;
        case 'generate':
          await generateImages(job, generationInputs(job), save, signal, services, workflow, generation,
            adapters.generationArtifact, saveReceipt, generationImages, adapters.imagesArtifact);
          return;
      }
    }
  } finally {
    clipboard.clear();
    generationImages.length = 0;
    opened?.stopTracking();
  }
}
