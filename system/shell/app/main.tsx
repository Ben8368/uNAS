import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'

import App from '@os/system/shell/app/App'
import { AppLoadBoundary } from '@os/system/shell/windows/AppLoadBoundary'

function Ready() {
  useEffect(() => { (globalThis as any).webKernel?.port.postMessage({ rendered:true }) }, [])
  return null
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppLoadBoundary resetKey="desktop">
      <App />
      <Ready />
    </AppLoadBoundary>
  </StrictMode>,
)
