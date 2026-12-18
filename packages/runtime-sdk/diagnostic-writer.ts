type Diagnostic = {
  module: string;
  event: 'search-started' | 'search-response' | 'search-completed' | 'search-failed' | 'image-read-failed' | 'task-failed';
  level: 'normal' | 'warning' | 'error';
  code?: 'driver-check' | 'page-changed' | 'response-timeout' | 'response-invalid' | 'cover-link-mismatch' | 'image-download' | 'other';
  status?: number;
  durationMs?: number;
};

let pending = Promise.resolve();
let queued = 0;

export function recordDiagnostic(entry: Diagnostic): void {
  if (!(globalThis as any).webKernel || queued >= 300) return;
  queued++;
  pending = pending.then(async () => {
    const { writeDiagnostic } = await import('./boot');
    await writeDiagnostic(entry);
  }).catch(() => {
    console.warn('诊断日志写入失败');
  }).finally(() => { queued--; });
}
