import { useInstalledApps } from '@os/system/shell/apps/AppAccess'
import { appRegistry, isBuiltin, systemApps } from '@os/system/shell/apps/appRegistry'
import { useWindowStore } from '@os/system/shell/windows/windowStore'

export function DesktopIcons() {
  const openWindow = useWindowStore(state => state.openWindow)
  const { snapshot } = useInstalledApps()
  const available = appRegistry.filter(app => [systemApps.center, systemApps.logs].includes(app.id) || !isBuiltin(app.id) && snapshot?.apps.some(item =>
    item.entry.id === app.id && item.enabled && !snapshot.revoked.includes(item.entry.manifestSha256)))
  return (
    <nav className="icon-grid" aria-label="桌面应用">
      {available.map(app => (
        <button type="button" key={app.id} id={`desktop-${app.id}`} className="app-icon"
          title={app.title} onClick={() => openWindow(app.id)}>
          <span className="app-icon-img"><img src={app.icon} alt="" draggable={false} /></span>
          <span className="app-icon-label">{app.title}</span>
        </button>
      ))}
    </nav>
  )
}
