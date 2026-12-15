import { desktopInstances, observeApps, type AppDirectoryState } from '@webos/runtime-sdk/client'
import { useEffect, useState, type ReactNode } from 'react'
import { authorizeLaunch } from '@kernel/packages'
import { getDesktopApp } from './appRegistry'

function launchableApp(snapshot: AppDirectoryState | undefined, id: string) {
  const app = snapshot?.apps.find(item => item.entry.id === id)
  return app?.enabled && !snapshot.revoked.includes(app.entry.manifestSha256) ? app : undefined
}

function authorizationKey(snapshot: AppDirectoryState | undefined, id: string) {
  const app = launchableApp(snapshot, id)
  return app ? JSON.stringify([app.entry.manifestSha256, app.grants]) : undefined
}

export function useInstalledApps(appId?: string) {
  const [state, setState] = useState<{ snapshot?: AppDirectoryState; revision: number }>({ revision: 0 })
  useEffect(() => {
    function apply(snapshot: AppDirectoryState | undefined) {
      // Invalidate on each transition, including storage events batched into one render.
      setState(previous => ({
        snapshot,
        revision: previous.revision + Number(
          appId !== undefined && authorizationKey(previous.snapshot, appId) !== authorizationKey(snapshot, appId),
        ),
      }))
    }
    return observeApps(apply)
  }, [appId])
  return state
}

export function AppAccess({ id, minimized, children }: { id: string; minimized?: boolean; children: ReactNode }) {
  const { snapshot, revision } = useInstalledApps(id)
  if (!snapshot) return <p role="status">正在读取安装状态…</p>
  const app = launchableApp(snapshot, id)
  if (!app) return <p role="alert">应用已停用、卸载或撤销。</p>
  return <AuthorizedApp key={revision} id={id} minimized={minimized} digest={app.entry.manifestSha256}>{children}</AuthorizedApp>
}

function AuthorizedApp({ id, digest, minimized, children }: { id: string; digest: string; minimized?: boolean; children: ReactNode }) {
  const [authorization, setAuthorization] = useState<{ error?: string }>()
  const authorized = !!authorization && !authorization.error
  useEffect(() => {
    if (!authorized || !desktopInstances) return
    const instance = desktopInstances.start(id, undefined, true)
    return () => instance.stop()
  }, [id, authorized])
  useEffect(() => {
    if (!authorized) return
    const instance = desktopInstances?.get(id)
    if (minimized) instance?.suspend()
    else instance?.resume()
  }, [id, authorized, minimized])
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    void authorizeLaunch(id).then(({ app, executable, expires }) => {
      if (!active) return
      if (app.entry.manifestSha256 !== digest
        || (executable.runtime !== 'desktop' && executable.runtime !== 'workflow')
        || executable.windowId !== id || !getDesktopApp(id)) {
        throw new Error('签名应用入口与工作台界面不匹配。')
      }
      setAuthorization({})
      function checkExpiry() {
        const remaining = expires - Date.now()
        if (remaining <= 0) {
          setAuthorization({ error: '签名目录已过期，请重新打开应用。' })
        } else {
          timer = setTimeout(checkExpiry, Math.min(remaining, 2 ** 31 - 1))
        }
      }
      checkExpiry()
    }).catch(error => {
      if (active) setAuthorization({ error: error instanceof Error ? error.message : String(error) })
    })
    return () => { active = false; clearTimeout(timer) }
  }, [id, digest])

  if (!authorization) return <p role="status">正在验证应用…</p>
  if (authorization.error) return <p role="alert">{authorization.error}</p>
  return children
}
