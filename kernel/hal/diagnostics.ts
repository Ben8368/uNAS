const storageKey = 'webkernel:diagnostics:v1';
const maxEntries = 300;
const levels = ['normal', 'warning', 'error'] as const;
const events = ['search-started', 'search-response', 'search-completed', 'search-failed', 'image-read-failed', 'task-failed'] as const;
const codes = ['driver-check', 'page-changed', 'response-timeout', 'response-invalid', 'cover-link-mismatch', 'image-download', 'other'] as const;

type Diagnostic = {
  module: string;
  event: typeof events[number];
  level: typeof levels[number];
  code?: typeof codes[number];
  status?: number;
  durationMs?: number;
};
type Entry = Diagnostic & { at: number; sequence: number };
type Log = { sequence: number; entries: Entry[] };

let pending = Promise.resolve();

function valid(value: unknown): value is Diagnostic {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Diagnostic;
  return Object.keys(input).every(key => ['module', 'event', 'level', 'code', 'status', 'durationMs'].includes(key))
    && typeof input.module === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(input.module)
    && events.includes(input.event) && levels.includes(input.level)
    && (input.code === undefined || codes.includes(input.code))
    && (input.status === undefined || Number.isInteger(input.status) && input.status >= 0 && input.status <= 599)
    && (input.durationMs === undefined || Number.isInteger(input.durationMs) && input.durationMs >= 0 && input.durationMs <= 600_000);
}

async function load(): Promise<Log> {
  const stored = await chrome.storage.local.get<{ [storageKey]?: Log }>(storageKey);
  return stored[storageKey] ?? { sequence: 0, entries: [] };
}

// 后台服务工作线程串行更新，同一毫秒的记录也有独立游标。
function change(update: (log: Log) => Log) {
  const write = pending.then(async () => chrome.storage.local.set({ [storageKey]: update(await load()) }));
  pending = write.catch(() => {});
  return write;
}

export function appendDiagnostic(input: unknown, moduleIds: readonly string[]) {
  if (!valid(input) || !moduleIds.includes(input.module)) throw new Error('诊断日志格式或模块无效。');
  return change(({ sequence, entries }) => ({
    sequence: sequence + 1,
    entries: [...entries, { ...input, at: Date.now(), sequence: sequence + 1 }].slice(-maxEntries),
  }));
}

export async function readDiagnostics(after = 0, limit = maxEntries) {
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > maxEntries)
    throw new Error('诊断日志读取参数无效。');
  await pending;
  return (await load()).entries.filter(entry => entry.sequence > after).slice(0, limit);
}

export function clearDiagnostics() {
  return change(({ sequence }) => ({ sequence, entries: [] }));
}
