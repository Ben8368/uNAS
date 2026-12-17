import type { Artifact } from '@kernel/protocol';
import type { CoreIdentity } from '@kernel/wasm';
import type { ImageSettings } from '@webos/driver-sdk/creative-image';
export type Reference = { name: string; type: string; base64: string };
export type Settings = Omit<ImageSettings, 'refImages'>;
export type ImageJob = {
  id: string; settings: Settings; stage: 'uploading' | 'submitting' | 'waiting' | 'done' | 'paused' | 'failed';
  remoteId?: string; images?: string[]; error?: string; workflow: Artifact; driver: Artifact; core: CoreIdentity;
  account?: string;
};
export type Command = { type: 'read' } | { type: 'start'; settings: Settings; references: Reference[]; consent: boolean }
  | { type: 'recover'; id: string };
