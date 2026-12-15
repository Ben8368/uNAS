// 仅为尚未提供 appDirectory 1 的旧宿主组装。新构建直接消费内核公开接口。
import { localStorageArea, type StorageChange } from '@kernel/browser'
import { appStorageKey, installedApps, type InstalledSnapshot } from '@kernel/packages'
import type { Entry } from '@kernel/protocol'
import type { AppDirectoryState } from '@webos/runtime-sdk/client'
import { compareVersions } from '@kernel/versions'

export const appDirectory = {
  incompatibility(entry: Entry) {
    const req = (entry as Entry & { requirements?: { capabilities?: string[]; hosts?: string[]; minimumHostVersion: string } }).requirements
    if (req === undefined) return
    if (!Array.isArray(req?.capabilities) || !Array.isArray(req.hosts) || typeof req.minimumHostVersion !== 'string'
      || !/^\d+\.\d+\.\d+$/.test(req.minimumHostVersion)) return '应用兼容性声明无效。'
    if (!req.hosts.includes('full')) return '此应用需要独立宿主。'
    if (req.capabilities.includes('input.text') || compareVersions(req.minimumHostVersion, '0.2.4') > 0) {
      return '请更新宿主后安装此应用。'
    }
  },
  observe(apply: (state?: AppDirectoryState) => void, failed?: (error: unknown) => void) {
    let initial = true
    function publish(state?: InstalledSnapshot) {
      apply(state && { apps: state.apps.map(({ entry, enabled, grants }) => ({ entry, enabled, grants })), revoked: state.revoked })
    }
    function update(changes: Record<string, StorageChange>, area: string) {
      if (area !== 'local' || !Object.hasOwn(changes, appStorageKey)) return
      initial = false
      publish(changes[appStorageKey].newValue as InstalledSnapshot | undefined)
    }
    localStorageArea.changes.addListener(update)
    void installedApps().then(state => { if (initial) publish(state) }, error => { if (initial) failed?.(error) })
    return () => {
      initial = false
      localStorageArea.changes.removeListener(update)
    }
  },
}
