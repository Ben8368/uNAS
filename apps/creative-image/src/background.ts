import type { BackgroundContext } from '@webos/app-runtime/background';
import { createTaskRuntime } from '@product/instances';
import { authorizeLaunch } from '@kernel/packages';
import { browserPermissions } from '@kernel/browser';
import { assertCoreReady } from '@kernel/wasm';
import { driverFor } from '@webos/driver-sdk/resolve';
import { appId } from './definition';
import type { Command, ImageJob, Reference } from './types';

type State = { jobs: ImageJob[] };
export function createBackground(context: BackgroundContext) {
  const store = context.openStore<State>(async () => ({ jobs: [] }));
  const pending = new Map<string, Reference[]>();
  const driver = driverFor(appId, 'images.generate.v1');
  const runtime = createTaskRuntime(store, process, error => console.warn('生图任务暂停', error), appId);

  async function authorize(job?: ImageJob) {
    const workflow = await authorizeLaunch(appId, job?.workflow);
    if (workflow.executable.runtime !== 'workflow') throw new Error('工作流授权无效。');
    const adapter = await authorizeLaunch(driver.id, job?.driver);
    if (adapter.executable.runtime !== 'site-adapter') throw new Error('驱动授权无效。');
    if (!await browserPermissions.hasOrigins(driver.service.origins)) throw new Error('网站权限已撤销。');
    const core = await assertCoreReady(job?.core);
    const artifact = (a: typeof workflow.app) => ({ entry: a.entry, manifestText: a.manifestText, source: a.source });
    return { workflow: artifact(workflow.app), driver: artifact(adapter.app), core };
  }
  const patch = (id: string, value: Partial<ImageJob>) => runtime.update(state => {
    const job = state.jobs.find(j => j.id === id);
    if (!job) throw new Error('任务不存在。');
    Object.assign(job, value);
  });
  async function process(signal: AbortSignal, progress: () => void) {
    await context.schedule(true);
    try {
      for (const job of (await store.load()).jobs.filter(j => ['uploading', 'submitting', 'waiting'].includes(j.stage))) {
        try {
          signal.throwIfAborted();
          if (!job.account) throw new Error('缺少原任务的网站账号，请在网站核对任务。');
          await authorize(job);
          let urls: string[] = [];
          if (job.stage === 'uploading') {
            const files = pending.get(job.id);
            if (!files) throw new Error('上传已中断，请核对后重新创建任务。');
            pending.delete(job.id);
            for (const ref of files) {
              await authorize(job);
              const bytes = Uint8Array.from(atob(ref.base64), c => c.charCodeAt(0));
              const file = new File([bytes], ref.name, { type: ref.type });
              urls.push(await driver.service.uploadReference(file, signal, async () => {
                await patch(job.id, { stage: 'uploading' });
              }, job.account));
              progress();
            }
            await authorize(job);
            await driver.service.submitImage({ ...job.settings, refImages: urls }, signal,
              () => patch(job.id, { stage: 'submitting' }),
              remoteId => patch(job.id, { stage: 'waiting', remoteId }), job.account);
          } else if (job.stage === 'submitting') {
            throw new Error('提交结果不明确，请先在网站核对，系统不会自动重发。');
          }
          const current = (await store.load()).jobs.find(j => j.id === job.id);
          if (!current.remoteId) throw new Error('缺少网站任务编号。');
          for (;;) {
            signal.throwIfAborted();
            await authorize(current);
            const result = await driver.service.readImageTask(current.remoteId, signal, job.account);
            progress();
            if (result.state === 'success') { await patch(job.id, { stage: 'done', images: result.images }); break; }
            if (result.state === 'failed') { await patch(job.id, { stage: 'failed', error: '网站生成失败。' }); break; }
            await new Promise(resolve => setTimeout(resolve, 5000));
          }
        } catch (error) {
          await patch(job.id, { stage: 'paused', error: error instanceof Error ? error.message : String(error) });
        }
      }
    } finally { await context.schedule(false); }
  }
  return {
    commands: new Set(['read', 'start', 'recover']),
    kick: runtime.kick,
    async command(command: Command) {
      if (command.type === 'read') {
        const state = await runtime.serialize(() => store.load());
        return { jobs: state.jobs.map(({ id, settings, stage, remoteId, images, error }) =>
          ({ id, settings, stage, remoteId, images, error })) };
      }
      if (command.type === 'start') {
        if (command.consent !== true || !Array.isArray(command.references) || command.references.length > 10
          || command.references.some(r => !['image/png', 'image/jpeg'].includes(r.type)
            || typeof r.base64 !== 'string' || r.base64.length > 6990508 || !/^[A-Za-z0-9+/]+={0,2}$/.test(r.base64)
            || !/^[\w .-]{1,200}\.(png|jpe?g)$/i.test(r.name))) throw new Error('参考图或授权无效。');
        if (command.settings.mode === 'image_to_image' ? !command.references.length : command.references.length !== 0)
          throw new Error('参考图数量与模式不符。');
        const auth = await authorize();
        const account = await driver.service.readAccount();
        const id = crypto.randomUUID();
        await runtime.update(state => {
          if (state.jobs.some(j => ['uploading', 'submitting', 'waiting'].includes(j.stage))) throw new Error('已有生图任务运行中。');
          state.jobs.push({ id, settings: command.settings, stage: 'uploading', account, ...auth });
        });
        pending.set(id, command.references);
        runtime.resume();
      } else if (command.type === 'recover') {
        await runtime.update(state => {
          const job = state.jobs.find(j => j.id === command.id);
          if (!job || job.stage !== 'paused' || !job.remoteId) throw new Error('只有已确认网站编号的任务可以恢复查询。');
          if (!job.account) throw new Error('缺少原任务的网站账号，请在网站核对任务。');
          job.stage = 'waiting'; job.error = undefined;
        });
        runtime.resume();
      }
      return { ok: true };
    },
  };
}
