import { search, vision } from './src/drivers'
import { locationHost } from './src/host'
import { useEffect, useState } from 'react'
import type { Job } from './src/state'

export type LocationJob = {
  id: string
  place: string
  status: string
  phase: string
  error: string
  adapterIssue?: Job['adapterIssue']
  siteApplications?: Job['siteApplications']
  sources?: Job['sources']
  results: { index: number; result: string; confidence: string; reason: string }[]
}

export type LocationQueue = { jobs: LocationJob[]; active: unknown }

export type LocationHost = {
  read(): Promise<LocationQueue>
  subscribe(changed: () => void): () => void
  add(text: string, file?: File): Promise<void>
  start(): Promise<void>
  pause(): Promise<void>
  recover(id: string): Promise<void>
  resetUpload(id: string): Promise<void>
  retry(): Promise<void>
  exportResults(format?: 'history'): Promise<void>
}

const statuses = {
  pending: '待处理', running: '运行中', done: '完成', failed: '失败',
  uncertain: '待恢复', historical: '历史记录', review: '待核对',
}

function AdapterAlert({ job }: { job: LocationJob }) {
  if (!job.adapterIssue) return null
  const version = job.siteApplications?.find(app => app.id === job.adapterIssue)?.version
  const site = [search, vision].find(driver => driver.id === job.adapterIssue)?.title ?? job.adapterIssue
  return <p role="alert">
    {job.error} 在应用中心检查{site}适配更新{version && `（任务使用 v${version}）`}。
  </p>
}

function AutoOaiApp({ host }: { host: LocationHost }) {
  const [queue, setQueue] = useState<LocationQueue>()
  const [places, setPlaces] = useState('')
  const [file, setFile] = useState<File>()
  const [resetId,setResetId] = useState<string>()
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')

  useEffect(() => {
    let active = true
    let revision = 0
    function update() {
      const request = ++revision
      void host.read().then(value => {
        if (active && request === revision) {
          setQueue(value)
          setReadError('')
        }
      }, failure => {
        if (active && request === revision) {
          setReadError(failure instanceof Error ? failure.message : String(failure))
        }
      })
    }
    const unsubscribe = host.subscribe(update)
    update()
    return () => { active = false; unsubscribe() }
  }, [host])

  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setActionError('')
    try { await action() }
    catch (failure) { setActionError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }

  return (
    <section className="auto-oai-app">
      <form>
        <label>导入地点（Excel / CSV / TXT）<input type="file" accept=".xlsx,.csv,.txt" disabled={busy}
          onChange={event => setFile(event.currentTarget.files?.[0])} /></label>
        <label>或粘贴地点（每行一个）<textarea value={places} rows={3} disabled={busy}
          onChange={event => setPlaces(event.currentTarget.value)} /></label>
        <button className="app-tool-button" type="button" disabled={busy || (!file && !places.trim())} onClick={event => {
          const form = event.currentTarget.form
          void perform(async () => {
            await host.add(places, file)
            form.reset()
            setFile(undefined)
            setPlaces('')
          })
        }}>加入队列</button>
      </form>
      <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.currentTarget.checked)} />
        我确认有权使用这些图片并允许将它们提交给{vision.title}，且遵守两平台规则。
      </label>
      <div className="signed-app-actions">
        <button className="app-tool-button" disabled={busy || !consent || !!queue?.active}
          onClick={() => void perform(host.start)}>开始核验</button>
        <button className="app-tool-button" disabled={busy || !queue?.active}
          onClick={() => void perform(host.pause)}>暂停</button>
        <button className="app-tool-button" disabled={busy || !!queue?.active || !queue?.jobs.some(job => job.status === 'failed')}
          onClick={() => void perform(host.retry)}>重试失败任务</button>
        <button className="app-tool-button" disabled={busy || !queue?.jobs.length}
          onClick={() => void perform(host.exportResults)}>导出 CSV</button>
        <button className="app-tool-button" disabled={busy || !queue?.jobs.some(job => job.results.length)}
          onClick={() => void perform(() => host.exportResults('history'))}>导出只读历史</button>
      </div>
      {readError && <p role="alert">{readError}</p>}
      {actionError && <p role="alert">{actionError}</p>}
      <h2>核验任务</h2>
      {queue?.jobs.length === 0 && <p>暂无任务。</p>}
      <ul>
        {queue?.jobs.map(job => <li key={job.id}>
          <AdapterAlert job={job} />
          <details>
            <summary>{job.place} · {statuses[job.status] ?? job.status}</summary>
            {job.phase && <p>{job.phase}</p>}
            {job.error && !job.adapterIssue && <p>{job.error}</p>}
            {job.status === 'review' && <button className="app-tool-button" disabled={busy || !!queue.active}
              onClick={() => setResetId(job.id)}>核对后重置上传</button>}
            {job.status === 'review' && resetId === job.id && <div role="alert">
              请检查「{job.place}」的原会话，确认未发送并清理残留草稿。重置后下次开始时会重新上传。
              <button disabled={busy || !!queue.active} onClick={() => { setResetId(undefined); void perform(() => host.resetUpload(job.id)) }}>确认重置</button>
              <button onClick={() => setResetId(undefined)}>取消</button>
            </div>}
            {job.status === 'uncertain' && <button className="app-tool-button" disabled={busy || !!queue.active}
              onClick={() => void perform(() => host.recover(job.id))}>读取原会话回复</button>}
            {job.sources?.map((source, index) => <div key={index} className="signed-app-actions">
              <span>图片 {index + 1} · {source.title || search.title}</span>
              <button className="app-tool-button" disabled={busy}
                onClick={() => void perform(() => search.service.openSource(source, false))}>打开笔记</button>
              <button className="app-tool-button" disabled={busy}
                onClick={() => void perform(() => search.service.openSource(source, true))}>下载封面</button>
            </div>)}
            {job.results.map(result => <p key={result.index}>
              图片 {result.index} · {result.result} · {result.confidence} · {result.reason}
            </p>)}
          </details>
        </li>)}
      </ul>
    </section>
  )
}

export default function App() { return <AutoOaiApp host={locationHost} /> }
