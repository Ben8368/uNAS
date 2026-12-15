import type { DownloadItem } from '@kernel/downloads'
import { useState } from 'react'
import { useVisibilityPolling } from '@webos/ui/hooks/useVisibilityPolling'
import { listActiveDownloads } from './browserDownloads'

export function useActiveDownloads(intervalMs = 1000) {
  const [snapshot, setSnapshot] = useState<{ items?: DownloadItem[]; error?: string }>({})
  useVisibilityPolling(async signal => {
    try {
      const items = await listActiveDownloads()
      if (!signal.aborted) setSnapshot({ items })
    } catch {
      if (!signal.aborted) setSnapshot({ error: '无法读取 Chrome 下载状态。' })
    }
  }, intervalMs)
  return snapshot
}
