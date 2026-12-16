import { ImageClipboard } from '@webos/driver-sdk/image-clipboard';
import { assertCoreReady } from '@kernel/wasm';
import { getCorePrompt, parseCoreReply } from './core';
import { getLocationWorkflow, getSiteAdapter } from './application';
import type { Artifact } from '@kernel/protocol';
import * as sites from './sites';
import { conversationUrl, type Chat, type Job, type Settings } from './state';
import type { VisionAdapter, SearchAdapter } from '@webos/driver-sdk/contracts';
import { vision } from './drivers';

export const taskServices = { ...sites, assertCoreReady, getCorePrompt, parseCoreReply, getLocationWorkflow, getSiteAdapter };
export type TaskServices = typeof taskServices;
type Checkpoint = (patch: Partial<Job>) => Promise<void>;
type Workflow = Awaited<ReturnType<typeof getLocationWorkflow>>;

export async function recoverReply(job: Job, settings: Settings, save: Checkpoint, signal: AbortSignal, services: TaskServices, workflow?: Workflow, adapter: VisionAdapter = vision.service.legacyAdapter) {
  if (job.application && !workflow) throw new Error('缺少原任务的签名应用包。');
  if (!/^LC[A-Za-z0-9]{20}$/.test(job.token)) throw new Error('原任务没有可验证的核验编号。');
  const stableReads = workflow?.definition.workflow.stableReplyReads ?? 3;
  await services.requireSitePermissions(true);
  const core = await services.assertCoreReady(job.core);
  const chat = await services.reconnectChat(job, signal, settings, adapter);
  await save({ chat, core });
  let previous = '';
  let parsedText = '';
  let repeats = 0;
  const results = await sites.waitFor(async () => {
    const reply = await services.readChat(chat, settings, adapter, job.token, job.aiUrl);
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
  await save({ status: 'done', phase: '', results, error: '', errorCode: undefined });
}

export async function executePlace(job: Job, settings: Settings, save: Checkpoint, signal: AbortSignal, services: TaskServices, workflow: Workflow,
  adapters: { images: SearchAdapter; vision: VisionAdapter; visionArtifact: Artifact }) {
  await services.requireSitePermissions();
  const core = await services.assertCoreReady();
  await save({ core });
  const clipboard = new ImageClipboard(signal);
  const transfer = 'paste';
  let opened: Awaited<ReturnType<TaskServices['openChat']>>;
  let chat: Chat;
  let prompt: string;

  try {
    for (const step of workflow.definition.workflow.start) {
      signal.throwIfAborted();
      switch (step) {
        case 'find-covers': {
          await save({ phase: 'search' });
          const covers = await services.findCovers(job.place, settings, signal, adapters.images);
          if (covers.length !== 5) throw new Error('地点核验需要 5 张有效封面。');
          await save({ sources: covers });
          break;
        }
        case 'read-images':
          await save({ phase: 'images' });
          for (const [index, cover] of job.sources.entries()) clipboard.copy(await services.readImage(cover, index, signal));
          break;
        case 'open-chat':
          opened = await services.openChat(settings, adapters.vision, signal, transfer);
          chat = opened.chat;
          break;
        case 'build-prompt':
          prompt = await services.getCorePrompt(job.place, job.token, core);
          break;
        case 'prepare-chat':
          await services.getLocationWorkflow(workflow.artifact);
          await services.getSiteAdapter(vision, adapters.visionArtifact);
          await services.requireSitePermissions();
          await services.assertCoreReady(core);
          await save({ chat, aiUrl: chat.url, phase: 'uploading' });
          signal.throwIfAborted();
          await clipboard.paste(5, images =>
            services.prepareChat(chat, settings, adapters.vision, images, prompt, job.token, signal, transfer));
          await save({ phase: 'prepared' });
          break;
        case 'submit':
          await services.getLocationWorkflow(workflow.artifact);
          await services.getSiteAdapter(vision, adapters.visionArtifact);
          await services.requireSitePermissions(true);
          await services.assertCoreReady(core);
          await save({ phase: 'sending' });
          signal.throwIfAborted();
          const receipt = await services.sendChat(chat, settings, adapters.vision, job.token, prompt);
          if (!receipt?.address) throw new Error('豆包会话未确认，请核对发送结果。');
          await save({ aiUrl: receipt.address });
          if (!receipt.complete) throw new Error('豆包回复未完整结束，请核对原会话。');
          await save({ phase: 'reply', replyUntil: Date.now() + settings.timeout * 1000 });
          break;
        case 'collect-reply':
          await recoverReply(job, settings, save, signal, services, workflow, adapters.vision);
          await opened.release(job.aiUrl, job.chat);
          return;
      }
    }
  } finally {
    clipboard.clear();
    opened?.stopTracking();
  }
}
