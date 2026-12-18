type Diagnostic = {
  module: string;
  event: 'search-started' | 'search-response' | 'search-completed' | 'search-failed' | 'image-read-failed' | 'task-failed';
  level: 'normal' | 'warning' | 'error';
  code?: 'driver-check' | 'page-changed' | 'response-timeout' | 'response-invalid' | 'cover-link-mismatch' | 'image-download' | 'other';
  status?: number;
  durationMs?: number;
};

export async function recordDiagnostic(entry: Diagnostic) {
  if (!(globalThis as any).webKernel) return;
  try {
    const { writeDiagnostic } = await import('./boot');
    await writeDiagnostic(entry);
  } catch {
    console.warn('诊断日志写入失败');
  }
}
