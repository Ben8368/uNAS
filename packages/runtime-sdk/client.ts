import { appDirectory } from '@product/app-directory'
import { instanceSnapshot, windows } from '@product/instances'
import type { Entry } from '@kernel/protocol'
import { invoke, subscribeWorkspaceEvents } from '@kernel/ipc'
import { getBuildMetadata } from '@kernel/build'
import type { Policy, powerStatus } from '@kernel/power'

export type AppDirectoryState = {
  apps: { entry: Entry; enabled: boolean; grants: string[] }[]
  revoked: string[]
}
export const observeApps = appDirectory.observe
export const appIncompatibility = appDirectory.incompatibility

export function taskClient<C extends { type: string }, R>(id: string) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || id === 'kernel') throw new Error('无效的任务服务。')
  return {
    send: (command: C) => invoke<R>(`${id}.${command.type}`, command),
    subscribe: (refresh: () => void) => subscribeWorkspaceEvents(id, refresh),
  }
}

type InstanceInfo = { appId: string; instanceId: string; kind: 'window' | 'task' | 'sandbox'; state: string }
export type Status = ReturnType<typeof powerStatus> & { instances?: InstanceInfo[] }
export const desktopInstances = windows
export function activeInstances(status: Status): InstanceInfo[] {
  return [...instanceSnapshot(), ...(status.instances ?? [])]
}
export type ExtensionUpdate = { version: string; releasePage: string }

export const system = {
  apiVersion: 1,
  status: () => invoke<Status>('kernel.status'),
  setPolicy: (value: Policy) => invoke<Status>('kernel.policy', { value }),
  copyDiagnostics: () => invoke<Status>('kernel.copy'),
  checkUpdate: () => invoke<ExtensionUpdate | undefined>('kernel.extension-update'),
  openUpdate: (value: string) => invoke<void>('kernel.open-update', { value }),
  async version(): Promise<string> {
    const { version } = await getBuildMetadata()
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无法读取扩展版本。')
    return version
  },
}
export const openImageResult = (value: string) => invoke<void>('kernel.open-image-result', { value })

export type DiagnosticEntry = {
  at: number
  sequence: number
  module: string
  event: string
  level?: 'normal' | 'warning' | 'error'
  code?: string
  status?: number
  durationMs?: number
}

export type DiagnosticConnection = { extensionId: string; reader: string; revision: string }

export const diagnostics = {
  read: () => invoke<DiagnosticEntry[]>('kernel.diagnostics.read'),
  clear: () => invoke<void>('kernel.diagnostics.clear'),
  connection: () => invoke<DiagnosticConnection>('kernel.diagnostics.connection'),
  authorize: (reader: string, revision: string) =>
    invoke<DiagnosticConnection & { updated: boolean }>('kernel.diagnostics.authorize', { value: { reader, revision } }),
}
