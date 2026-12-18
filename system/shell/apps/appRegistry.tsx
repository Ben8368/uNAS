import { lazy, type ComponentType } from 'react'
import { desktop } from '@product/desktop'

import systemApps from '@webos/runtime-sdk/system-apps.json'
export { systemApps }

type App = { id: string; title: string; icon: string; component: ComponentType; window?: { width: number; height: number } }
const builtins: App[] = [
  {
    id: systemApps.settings, title: '系统设置', icon: '/static/dock/system-settings.svg', window: { width: 960, height: 600 },
    component: lazy(() => import('@os/system/settings/SystemSettings')),
  },
  {
    id: systemApps.center, title: '应用中心', icon: '/static/app/icons/default/store.png', window: { width: 1100, height: 640 },
    component: lazy(() => import('@os/system/app-center/AppCenter')),
  },
  {
    id: systemApps.logs, title: '日志', icon: '/static/dock/system-logs.svg', window: { width: 936, height: 545 },
    component: lazy(() => import('@os/system/logs/LogsApp')),
  },
]
const applications: App[] = desktop.map(({ load, ...app }) => ({ ...app, component: lazy(load) }))
export const appRegistry = [...builtins, ...applications]
export const isBuiltin = (id: string) => builtins.some(app => app.id === id)

export type AppId = string

export function getRegisteredApp(id: AppId) {
  return appRegistry.find(app => app.id === id)!
}

export function getDesktopApp(id: string) {
  return applications.find(app => app.id === id)
}
