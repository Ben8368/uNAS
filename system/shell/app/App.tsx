import { LeftNavbar } from '@os/system/shell/navigation/LeftNavbar'
import { WindowContainer } from '@os/system/shell/windows/WindowContainer'
import { DesktopIcons } from '@os/system/shell/desktop/DesktopIcons'
import { RightPanel } from '@os/system/shell/right-panel'

export default function App() {
  return (
    <div className="mt-desktop">
      <LeftNavbar />
      <div className="mt-main"><DesktopIcons /></div>
      <WindowContainer />
      <RightPanel />
    </div>
  )
}
