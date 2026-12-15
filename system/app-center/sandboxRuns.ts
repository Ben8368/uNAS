import type { Entry } from '@kernel/protocol';
import type { AppDirectoryState } from '@webos/runtime-sdk/client';
import type { SampleResult } from '@kernel/sandbox';

type Run = {
  entry: Entry;
  controller: AbortController;
  pending: boolean;
  output?: SampleResult;
  error?: string;
};

export function createSandboxRuns(changed: () => void) {
  const runs = new Map<string, Run>();

  function forget(id: string) {
    const run = runs.get(id);
    if (!run) return;
    runs.delete(id);
    run.controller.abort();
    changed();
  }

  return {
    get: (id: string) => runs.get(id),
    list: () => [...runs.values()],
    stop(id: string) { runs.get(id)?.controller.abort(); },
    clear() {
      for (const run of runs.values()) run.controller.abort();
      runs.clear();
    },
    reconcile(state: AppDirectoryState | undefined) {
      for (const [id, run] of runs) {
        const { manifestSha256 } = run.entry;
        const app = state?.apps.find(item => item.entry.id === id);
        if (!app || app.entry.manifestSha256 !== manifestSha256) forget(id);
        else if (!app.enabled || state.revoked.includes(manifestSha256)) {
          if (run.pending) run.controller.abort();
          else if (run.output) forget(id);
        }
      }
    },
    async launch(entry: Entry, execute: (signal: AbortSignal) => Promise<SampleResult>) {
      const { id } = entry;
      if (runs.get(id)?.pending) return;
      const run: Run = { entry, controller: new AbortController(), pending: true };
      runs.set(id, run);
      changed();
      try {
        const output = await execute(run.controller.signal);
        if (run.controller.signal.aborted) throw new Error('应用运行已停止。');
        run.output = output;
      } catch (error) {
        run.error = run.controller.signal.aborted ? '应用运行已停止。'
          : error instanceof Error ? error.message : '沙箱应用运行失败。';
      } finally {
        run.pending = false;
        if (runs.get(id) === run) changed();
      }
    },
  };
}
