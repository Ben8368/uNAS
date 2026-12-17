import { historyRecords } from './history'
import type { LocationHost } from '../App'
import { browserPermissions } from '@kernel/browser'
import { taskClient } from '@webos/runtime-sdk/client'
import { locationAppId } from './definition'
import type { Command, QueueView } from './state'
import { generationDriver, originalFilter, resolveSelection } from './drivers'
import { exportCSV, parseCSV, placesFromRows, readUtf8File } from './workflow-data'
import { readXlsx } from '@webos/file-formats/xlsx'

const client = taskClient<Command, { queue: QueueView; error?: string }>(locationAppId)

async function command(command: Command): Promise<QueueView> {
  const response = await client.send(command)
  if (!response?.queue) throw new Error(response?.error ?? '地点核验后台暂不可用。')
  return response.queue
}

async function requestOrigins(origins: string[]) {
  if (!await browserPermissions.requestOrigins(origins)) throw new Error('需要授权访问核验网站。')
}

export const locationHost: LocationHost = {
  read: () => command({ type: 'read' }),
  subscribe: client.subscribe,
  async add(text, file) {
    const places = text.split(/\r?\n/)
    if (file) {
      const suffix = file.name.split('.').pop()?.toLowerCase()
      if (suffix === 'xlsx') places.push(...placesFromRows(await readXlsx(file)))
      else if (suffix === 'csv') places.push(...placesFromRows(parseCSV(await readUtf8File(file))))
      else if (suffix === 'txt') places.push(...(await readUtf8File(file)).split(/\r?\n/))
      else throw new Error('请选择 Excel、CSV 或 TXT 文件。')
    }
    await command({ type: 'add', places })
  },
  async start(selection, consent) {
    await requestOrigins(resolveSelection(selection).origins)
    await command({ type: 'start', selection, consent })
  },
  async pause() { await command({ type: 'pause' }) },
  async retry() { await command({ type: 'retry' }) },
  async resetUpload(id) { await command({ type: 'reset-upload', id }) },
  async recover(job) {
    const { id } = job
    await requestOrigins(originalFilter(job).service.origins)
    await command({ type: 'recover', id })
  },
  async recoverGeneration(job) {
    if (!job.generations?.every(item => item.stage === 'done')) {
      const driver = generationDriver(job.selection.generation.driver)
      await requestOrigins(driver.service.origins)
    }
    await command({ type: 'recover-generation', id: job.id })
  },
  async exportResults(format) {
    const { jobs } = await command({ type: 'read' })
    let file: Blob
    if (format === 'history') {
      const records = historyRecords(jobs)
      if (!records.length) throw new Error('没有可导出的历史结果。')
      file = new Blob([JSON.stringify(records)], { type: 'application/json' })
      if (file.size > 1024 * 1024 || records.length > 256) throw new Error('历史记录超过导入上限，请使用 CSV 导出。')
    } else file = new Blob([exportCSV(jobs)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(file)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = format === 'history' ? 'WebOS-history.json' : '地点核验.csv'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  },
}
