import type { DownloadItem } from '@kernel/downloads'
export { startBrowserDownload, listActiveDownloads, cancelBrowserDownload } from '@kernel/downloads'

export function downloadName(item: DownloadItem) {
  return item.filename.split(/[\\/]/).filter(Boolean).at(-1) || `下载 ${item.id}`
}

export function downloadProgress(item: DownloadItem) {
  if (item.totalBytes <= 0) return undefined
  return Math.max(0, Math.min(100, Math.round(item.bytesReceived / item.totalBytes * 100)))
}
