import { precheckPlaces, sleep } from './workflow-data';
import type { Artifact } from '@kernel/protocol';
import { createTaskRuntime } from '@product/instances';
import { PlatformError } from '@kernel/errors';
import { executePlace, recoverReply, taskServices, type TaskServices } from './executor';
import { canRecoverGeneration, emptyJob, interruptedStatus, normalizeSettings, recordTaskEvent, type Selection, type Command, type Job, type Queue, type Run } from './state';
import { type QueueStore } from './store';
import { generationDriver, originalFilter, resolveSelection } from './drivers';
import { validateGenerationSettings } from '@webos/driver-sdk/creative-image';
import { recoverGenerations } from './generation';
import { SiteAdapterError } from '@webos/driver-sdk/page';
import { recordDiagnostic } from '@webos/runtime-sdk/diagnostic-writer';

const paused = () => new PlatformError('TASK_PAUSED', '用户已暂停核验。');
const interruptedTask = () => new PlatformError('TASK_INTERRUPTED', '上次任务中断，请核对后继续。');
const maxUnfinishedJobs = 500;
const resultKey = ({ id, token }: Job) => JSON.stringify([id, token]);

export function createLocationController(store: QueueStore, schedule: (active: boolean) => Promise<void>, services: TaskServices = taskServices, appId?: string) {
  const unsavedResults = new Map<string, Job>();
  const runtime = createTaskRuntime({ load: () => store.load(), save: saveQueue }, processRun,
    error => console.warn('地点核验任务暂时无法推进', error), appId);
  const { serialize, update, kick } = runtime;

  function saveQueue(queue: Queue) {
    const recoverable = queue.jobs.filter(job => ['running', 'uncertain', 'generation-review'].includes(job.status));
    const digests = (jobs: Job[]) => new Set(jobs.flatMap(job =>
      [job.application?.manifestSha256, ...(job.siteApplications ?? []).map(app => app.manifestSha256)]));
    const retained = digests(recoverable);
    // 旧版写入队列时会清理 appArtifacts，生图恢复所需的签名包另行保存在同一个检查点。
    const generation = digests(recoverable.filter(job => job.selection?.generation));
    if (generation.size || queue.generationArtifacts) {
      const artifacts = new Map([...(queue.appArtifacts ?? []), ...(queue.generationArtifacts ?? [])]
        .map(bundle => [bundle.entry.manifestSha256, bundle]));
      queue.generationArtifacts = [...artifacts.values()].filter(bundle => generation.has(bundle.entry.manifestSha256));
    }
    if (queue.appArtifacts) queue.appArtifacts = queue.appArtifacts.filter(bundle => retained.has(bundle.entry.manifestSha256));
    return store.save(queue).catch(cause => {
      throw new PlatformError('STORAGE_WRITE_FAILED', cause instanceof Error ? cause.message : '任务检查点无法写入。', { cause });
    });
  }

  function stopJob(queue: Queue, job: Job, error: unknown) {
    job.status = interruptedStatus(job.phase);
    job.error = error instanceof Error ? error.message : String(error);
    job.errorCode = error instanceof PlatformError ? error.code : 'TASK_STEP_FAILED';
    job.adapterIssue = error instanceof SiteAdapterError ? error.adapterId : undefined;
    recordTaskEvent(queue, job);
  }

  async function authorizeSelection(selection: Selection) {
    const { search, vision, paste, generation, origins } = resolveSelection(selection);
    if (generation) validateGenerationSettings(selection.generation.settings, generation.service.models);
    if (selection.generation?.inputs && (!['all', 'matched-high'].includes(selection.generation.inputs)
      || selection.generation.inputs === 'matched-high' && !vision)) throw new Error('生图输入策略无效。');
    const workflow = await services.getLocationWorkflow();
    await services.requireSitePermissions(origins);
    const images = await services.getSiteAdapter(search);
    const chat = vision && await services.getSiteAdapter(vision);
    const handoff = paste && await services.getSiteAdapter(paste);
    const output = generation && await services.getSiteAdapter(generation);
    return { workflow, images, chat, handoff, output };
  }

  async function processRun(signal: AbortSignal, progress: () => void) {
    await serialize(async () => { if ((await store.load()).active) await schedule(true); });
    while (!signal.aborted) {
      const queue = await serialize(() => store.load());
      const run = queue.active;
      if (!run) {
        if (queue.jobs.some(job => job.status === 'running')) {
          await update(state => {
            if (state.active) return;
            for (const job of state.jobs.filter(job => job.status === 'running')) {
              stopJob(state, job, interruptedTask());
            }
          });
        }
        await serialize(async () => { if (!(await store.load()).active) await schedule(false); });
        return;
      }
      const remaining = queue.nextAt - Date.now();
      if (remaining > 20_000) return;
      if (remaining > 0) await sleep(remaining);
      signal.throwIfAborted();

      const interrupted = queue.jobs.find(job => job.status === 'running');
      const job = interrupted ?? queue.jobs.find(job => run.recoveryId ? job.id === run.recoveryId &&
        (run.generationRecovery ? job.status === 'generation-review' : job.status === 'uncertain') : job.status === 'pending');
      if (!job) {
        await update(state => {
          if (state.active?.id === run.id) {
            state.active = null;
            state.nextAt = 0;
          }
        });
        continue;
      }

      // Persisted send intent is ambiguous even if Chrome never received the call.
      if (interrupted && (job.phase !== 'reply' || !(job.replyUntil > Date.now()))) {
        await recordFailure(run, job, interruptedTask());
        continue;
      }

      async function checkpoint(patch: Partial<Job>, ...artifacts: Artifact[]) {
        signal.throwIfAborted();
        if (patch.status === 'done') unsavedResults.set(resultKey(job), { ...job, ...patch });
        await update(state => {
          if (state.active?.id !== run.id) throw paused();
          const item = state.jobs.find(item => item.id === job.id);
          const transitioned = (patch.status !== undefined && patch.status !== item.status)
            || (patch.phase !== undefined && patch.phase !== item.phase);
          Object.assign(item, patch);
          if (transitioned) recordTaskEvent(state, item);
          for (const artifact of artifacts) {
            if (!state.appArtifacts?.some(bundle => bundle.entry.manifestSha256 === artifact.entry.manifestSha256)) {
              (state.appArtifacts ??= []).push(artifact);
            }
          }
          if (patch.status === 'done') {
            const pending = !run.recoveryId && state.jobs.some(item => item.status === 'pending');
            state.active = pending ? run : null;
            state.nextAt = pending ? Date.now() + state.settings.delay * 1000 : 0;
          }
        });
        progress();
        Object.assign(job, patch);
        if (patch.status === 'done') unsavedResults.delete(resultKey(job));
      }

      async function saveReceipt(index: number, submissionId: string, remoteId: string) {
        await update(state => {
          const item = state.jobs.find(candidate => candidate.id === job.id && candidate.token === job.token);
          const generation = item?.generations?.find(candidate => candidate.index === index && candidate.submissionId === submissionId);
          if (!generation || generation.stage !== 'submitting' || generation.remoteId)
            throw new Error('生图回执与原提交检查点不符。');
          Object.assign(generation, { stage: 'waiting', remoteId });
          if (state.active?.id === run.id && item.status === 'running') {
            item.phase = 'generation-waiting';
            recordTaskEvent(state, item);
          }
        });
        if (!signal.aborted) progress();
      }

      try {
        const artifacts = [...(queue.appArtifacts ?? []), ...(queue.generationArtifacts ?? [])];
        if (run.generationRecovery) {
          if (job.generations.every(item => item.stage === 'done')) {
            await checkpoint({ status: 'done', phase: '', error: '', errorCode: undefined });
            continue;
          }
          await checkpoint({ status: 'running' });
          const identity = job.application;
          const pinned = identity && artifacts.find(bundle => bundle.entry.id === identity.id
            && bundle.entry.version === identity.version && bundle.entry.manifestSha256 === identity.manifestSha256);
          if (!pinned) throw new Error('缺少原任务的签名应用包。');
          const workflow = await services.getLocationWorkflow(pinned);
          const generator = generationDriver(job.selection.generation.driver);
          const driver = job.siteApplications?.find(app => app.id === generator.id);
          const artifact = driver && artifacts.find(bundle => bundle.entry.id === driver.id
            && bundle.entry.version === driver.version && bundle.entry.manifestSha256 === driver.manifestSha256);
          if (!artifact) throw new Error('缺少原任务固定的驱动包。');
          await recoverGenerations(job, checkpoint, signal, services, workflow, generator, artifact);
          await update(state => { if (state.active?.id === run.id) { state.active = null; state.nextAt = 0; } });
        } else if (interrupted || run.recoveryId) {
          if (!interrupted) await checkpoint({ status: 'running', phase: 'reply', replyUntil: Date.now() + 60_000,
            error: '', errorCode: undefined, adapterIssue: undefined });
          let workflow;
          if (job.application) {
            const { id, version, manifestSha256 } = job.application;
            const pinned = artifacts.find(bundle => bundle.entry.id === id && bundle.entry.version === version
              && bundle.entry.manifestSha256 === manifestSha256);
            if (!pinned) throw new Error('缺少原任务的签名应用包。');
            workflow = await services.getLocationWorkflow(pinned);
          }
          const vision = originalFilter(job);
          const identity = job.siteApplications?.find(app => app.id === vision.id);
          const pinned = identity && artifacts.find(bundle => bundle.entry.id === identity.id
            && bundle.entry.version === identity.version && bundle.entry.manifestSha256 === identity.manifestSha256);
          if ((workflow?.dependencies.length || job.siteApplications || job.selection) && !pinned) throw new Error('缺少原任务固定的视觉适配包。');
          const visionAdapter = (await services.getSiteAdapter(vision, pinned)).adapter;
          await recoverReply(job, queue.settings, checkpoint, signal, services, workflow, visionAdapter);
        } else {
          await checkpoint({ status: 'running', phase: 'search', selection: run.selection, generationAccount: run.generationAccount,
            token: `LC${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}` });
          if (!run.selection) throw new Error('请重新选择物料来源后再开始。');
          const { workflow, images, chat, handoff, output } = await authorizeSelection(run.selection);
          const { id, version, manifestSha256 } = workflow.artifact.entry;
          const artifacts = [images.artifact, ...(chat ? [chat.artifact] : []), ...(handoff && (!chat || handoff.artifact.entry.id !== chat.artifact.entry.id) ? [handoff.artifact] : []), ...(output ? [output.artifact] : [])];
          const siteApplications = artifacts.map(({ entry }) => ({
            id: entry.id, version: entry.version, manifestSha256: entry.manifestSha256,
          }));
          await checkpoint({ application: { id, version, manifestSha256 }, siteApplications },
            workflow.artifact, ...artifacts);
          await executePlace(job, queue.settings, checkpoint, signal, services, workflow,
            { images: images.adapter, imagesArtifact: images.artifact, vision: chat?.adapter, visionArtifact: chat?.artifact, pasteArtifact: handoff?.artifact,
              generationArtifact: output?.artifact }, saveReceipt);
        }
      } catch (error) {
        await recordFailure(run, job, error);
      }
    }
  }

  function recordFailure(run: Run, job: Job, error: unknown) {
    return serialize(async () => {
      const queue = await store.load();
      if (queue.active?.id !== run.id) return;
      const item = queue.jobs.find(item => item.id === job.id);
      if (item?.status === 'running') {
        stopJob(queue, item, error);
      }
      queue.active = null;
      queue.nextAt = 0;
      await saveQueue(queue);
      if (appId && item)
        await recordDiagnostic({ module: appId, event: 'task-failed', level: 'error' });
    });
  }

  async function command(message: Command): Promise<Queue> {
    return serialize(async () => {
      const queue = await store.load();
      async function readOnly() {
        if (!unsavedResults.size) return queue;
        const jobs = queue.jobs.map(job => ['uncertain', 'generation-review'].includes(job.status)
          ? unsavedResults.get(resultKey(job)) ?? job : job);
        if (jobs.some((job, index) => job !== queue.jobs[index])) {
          const completed = { ...queue, jobs };
          for (const [index, job] of jobs.entries()) {
            if (job !== queue.jobs[index]) recordTaskEvent(completed, job);
          }
          try {
            await saveQueue(completed);
            for (const job of completed.jobs) {
              if (job.status === 'done') unsavedResults.delete(resultKey(job));
            }
            queue.jobs = completed.jobs;
            queue.appArtifacts = completed.appArtifacts;
            queue.generationArtifacts = completed.generationArtifacts;
            queue.events = completed.events;
          } catch {
            // Keep the buffered results available if storage is still failing.
          }
        }
        queue.jobs = queue.jobs.map(job => {
          if (job.status === 'done') return job;
          const result = unsavedResults.get(resultKey(job));
          return result ? { ...result, status: 'historical', error: '结果暂存于内存，请导出。' } : job;
        });
        return queue;
      }
      if (message.type === 'read') return readOnly();
      if (message.type === 'pause') {
        queue.active = null;
        queue.nextAt = 0;
        for (const job of queue.jobs.filter(job => job.status === 'running')) {
          stopJob(queue, job, paused());
        }
        await saveQueue(queue);
        runtime.pause(paused());
        await schedule(false);
        return queue;
      }
      if (queue.active || queue.jobs.some(job => job.status === 'running')) throw new Error('任务正在运行或暂停中，请稍候。');
      switch (message.type) {
        case 'add': {
          if (!Array.isArray(message.places) || message.places.some(place => typeof place !== 'string')) throw new Error('地点列表无效。');
          const { fresh, tooLong } = precheckPlaces(message.places, queue.jobs);
          if (tooLong) throw new Error('地点名称不能超过 300 字。');
          if (!fresh.length) return queue;
          const unfinished = queue.jobs.filter(job => job.status !== 'done' && job.status !== 'historical').length;
          if (unfinished + fresh.length > maxUnfinishedJobs) {
            throw new Error(`未结任务最多 ${maxUnfinishedJobs} 个地点，请处理部分任务后再添加。`);
          }
          queue.jobs.push(...fresh.map(place => emptyJob(crypto.randomUUID(), place)));
          break;
        }
        case 'settings':
          queue.settings = normalizeSettings(message.settings);
          break;
        case 'retry':
          queue.jobs = queue.jobs.map(job => job.status === 'failed' ? emptyJob(job.id, job.place) : job);
          break;
        case 'reset-upload':
          queue.jobs = queue.jobs.map(job => job.id === message.id && job.status === 'review' ? emptyJob(job.id, job.place) : job);
          break;
        case 'start': {
          const selection = message.selection;
          if (!selection?.source || typeof selection.extra !== 'string' || selection.extra.length > 120) {
            throw new Error('请选择物料来源，附加要求不能超过 120 字。');
          }
          if ((selection.filter || selection.generation) && message.consent !== true) throw new Error('请确认图片使用与提交授权。');
          if (!queue.jobs.some(job => job.status === 'pending')) throw new Error('没有待处理地点。');
          await authorizeSelection(selection);
          let generationAccount: string | undefined;
          if (selection.generation) {
            await services.assertCoreReady();
            generationAccount = await generationDriver(selection.generation.driver).service.readAccount();
          }
          queue.active = { id: crypto.randomUUID(), selection, generationAccount };
          break;
        }
        case 'recover': {
          const job = queue.jobs.find(job => job.id === message.id && job.status === 'uncertain');
          if (!job) throw new Error('该任务没有待核对的发送记录。');
          queue.active = { id: crypto.randomUUID(), recoveryId: message.id };
          break;
        }
        case 'recover-generation': {
          const job = queue.jobs.find(job => job.id === message.id && job.status === 'generation-review');
          if (!canRecoverGeneration(job)) throw new Error('没有可恢复的生图任务。');
          queue.active = { id: crypto.randomUUID(), recoveryId: message.id, generationRecovery: true };
          break;
        }
      }
      if (queue.active) await schedule(true);
      await saveQueue(queue);
      if (queue.active) runtime.resume();
      return queue;
    });
  }

  return { command, kick };
}
