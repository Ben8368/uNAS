import { interruptedStatus } from './interruption';
export { interruptedStatus };
import type { CoreIdentity } from '@kernel/wasm';
import type { Artifact, Entry } from '@kernel/protocol';
import type { ErrorCode } from '@kernel/errors';
import type { SiteAdapterError } from '@webos/driver-sdk/page';

import type { Chat, Cover, SearchSelectors, VisionSelectors } from '@webos/driver-sdk/contracts';
import type { ImageSettings } from '@webos/driver-sdk/creative-image';
export type GenerationSelection = { driver: string; inputs?: 'all' | 'matched-high'; settings: Pick<ImageSettings, 'model' | 'imagePrompt' | 'aspectRatio' | 'imageCount'> };
export type Selection = { source: string; filter?: string; paste?: string; extra: string; generation?: GenerationSelection };
export type Generation = { index: number; stage: 'planned' | 'uploading' | 'submitting' | 'waiting' | 'done'; submissionId?: string; remoteId?: string; images?: string[] };

const selectorKeys = ['card', 'cover', 'editor', 'send', 'composer', 'attachments', 'reply'] as const;
export type Settings = Partial<SearchSelectors & VisionSelectors> & { delay: number; timeout: number };
export const defaults: Settings = { delay: 8, timeout: 240 };
export type { Chat, Cover } from '@webos/driver-sdk/contracts';
export type Result = { index: number; result: string; confidence: string; reason: string };
// 任务仅保存已绑定的会话标识。
export type AppIdentity = Pick<Entry, 'id' | 'version' | 'manifestSha256'>;
export type Job = {
  id: string;
  place: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'uncertain' | 'historical' | 'review' | 'generation-review';
  phase: string;
  sources: Cover[];
  results: Result[];
  error: string;
  errorCode?: ErrorCode;
  adapterIssue?: SiteAdapterError['adapterId'];
  token: string;
  aiUrl: string;
  aiTab?: number | null;
  chat?: Chat;
  core?: CoreIdentity;
  application?: AppIdentity;
  selection?: Selection;
  siteApplications?: AppIdentity[];
  replyUntil?: number;
  imageHashes?: string[];
  generations?: Generation[];
  generationAccount?: string;
};
export type Run = { id: string; recoveryId?: string; generationRecovery?: boolean; selection?: Selection; generationAccount?: string };
export type TaskEvent = {
  at: number;
  jobId: string;
  status: Job['status'];
  phase: string;
  errorCode?: ErrorCode;
  adapterIssue?: Job['adapterIssue'];
};
export type Queue = { jobs: Job[]; settings: Settings; active: Run | null; nextAt: number; appArtifacts?: Artifact[]; generationArtifacts?: Artifact[]; events?: TaskEvent[] };
export type QueueView = Omit<Queue, 'appArtifacts' | 'generationArtifacts'>;

export function canRecoverGeneration(job?: Job) {
  const generations = job?.generations;
  return Boolean(generations?.length && (generations.every(item => item.stage === 'done')
    || generations.some(item => item.stage === 'waiting' && item.remoteId)));
}

export function recordTaskEvent(queue: Queue, job: Job) {
  const { id: jobId, status, phase, errorCode, adapterIssue } = job;
  queue.events = [...(queue.events ?? []).slice(-99), { at: Date.now(), jobId, status, phase, errorCode,
    ...(adapterIssue && { adapterIssue }) }];
}
export type Command =
  | { type: 'read' | 'pause' | 'retry' }
  | { type: 'add'; places: string[] }
  | { type: 'start'; consent: boolean; selection: Selection }
  | { type: 'recover' | 'reset-upload' | 'recover-generation'; id: string }
  | { type: 'settings'; settings: Settings };

export function normalizeSettings(input: Partial<Settings> = {}): Settings {
  const output = { ...defaults };
  for (const key of selectorKeys) {
    const value = input[key];
    if (typeof value === 'string' && value.length <= 1000 && (value.trim() || key === 'composer')) output[key] = value.trim();
  }
  for (const [key, min, max] of [['delay', 8, 300], ['timeout', 60, 600]] as const) {
    if (Number.isInteger(input[key]) && input[key] >= min && input[key] <= max) output[key] = input[key];
  }
  return output;
}

export function emptyJob(id: string, place: string): Job {
  return { id, place, status: 'pending', phase: '', sources: [], results: [], error: '', token: '', aiUrl: '' };
}

export function migrateLegacy(legacy?: { jobs?: Job[]; config?: Partial<Settings> }): Queue {
  const jobs: Job[] = Array.isArray(legacy?.jobs) ? legacy.jobs.map(job => {
    if (job.status === 'running' || job.status === 'failed' && interruptedStatus(job.phase) !== 'failed') {
      return { ...job, status: interruptedStatus(job.phase), errorCode: 'TASK_INTERRUPTED', error: '旧任务中断，请核对原会话后继续。' };
    }
    return job;
  }) : [];
  return { jobs, settings: normalizeSettings(legacy?.config), active: null, nextAt: 0 };
}
