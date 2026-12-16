import { LineIcon } from '@webos/ui/LineIcon'
import { observeApps } from '@webos/runtime-sdk/client'
import { sources, filters, originalSource } from './src/drivers'
import { locationHost } from './src/host'
import { useEffect, useRef, useState } from 'react'
import type { Job, Selection } from './src/state'

const pages = [['物料准备', 'folder'], ['成品生产', 'package']] as const
type LocationJob = Job
export type LocationQueue = { jobs: LocationJob[]; active: unknown }

export type LocationHost = {
  read(): Promise<LocationQueue>
  subscribe(changed: () => void): () => void
  add(text: string, file?: File): Promise<void>
  start(selection: Selection, consent: boolean): Promise<void>
  pause(): Promise<void>
  recover(job: Job): Promise<void>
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
  const site = [...sources, ...filters].find(driver => driver.id === job.adapterIssue)?.title ?? job.adapterIssue
  return <p role="alert">
    {job.error} 在应用中心检查{site}适配更新{version && `（任务使用 v${version}）`}。
  </p>
}

function AutoOaiApp({ host }: { host: LocationHost }) {
  const [page, setPage] = useState<string>('物料准备')
  const [enabled, setEnabled] = useState<string[]>([])
  const [source, setSource] = useState('')
  const [filter, setFilter] = useState('')
  const [extra, setExtra] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  function clearFile() {
    fileInput.current.value = ''
    setFile(undefined)
  }

  useEffect(() => observeApps(state => {
    const available = state?.apps.filter(app => app.enabled && !state.revoked.includes(app.entry.manifestSha256))
      .map(app => app.entry.id) ?? []
    setEnabled(available)
    setSource(value => available.includes(value) ? value : '')
    setFilter(value => available.includes(value) ? value : '')
    setConsent(false)
  }), [])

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

  const locked = busy || !!queue?.active
  const target = filters.find(item => item.id === filter)
  const jobs = queue?.jobs ?? []
  const pending = jobs.filter(job => job.status === 'pending').length
  const selection = { source, filter, extra: extra.trim() }
  const options = (drivers: typeof sources) => drivers.map(({ id, title }) =>
    <option key={id} value={id} disabled={!enabled.includes(id)}>
      {title}{!enabled.includes(id) && '（未启用）'}
    </option>)

  return (
    <div className="app-preview auto-oai-app">
      <aside className="app-preview-side">
        <nav className="app-preview-nav" aria-label="工作流程">
          {pages.map(([label, icon]) => (
            <button key={label} className="app-preview-nav-item" aria-current={page === label ? 'page' : undefined}
              onClick={() => setPage(label)}><LineIcon name={icon} />{label}</button>
          ))}
        </nav>
      </aside>
      <section className="app-preview-content" aria-label={page}>
        <div className="materials-panel" hidden={page !== '物料准备'}>
          <div className="app-preview-toolbar">
            <div className="app-toolbar-row">
              <strong>任务清单</strong>
              <button className="app-tool-button" disabled={locked} onClick={() => fileInput.current?.click()}>
                <LineIcon name="upload" />选择文件
              </button>
              <input type="file" ref={fileInput} hidden aria-label="任务清单文件" accept=".xlsx,.csv,.txt"
                onChange={event => setFile(event.currentTarget.files?.[0])} />
              {file ? <button className="materials-file" title="移除文件" onClick={clearFile} disabled={locked}>
                {file.name} ×</button> : <small>Excel / CSV / TXT</small>}
              <button className="app-tool-button app-toolbar-end" disabled={locked || (!file && !places.trim())}
                onClick={() => void perform(async () => {
                  await host.add(places, file)
                  clearFile()
                  setPlaces('')
                })}><LineIcon name="add" />加入队列</button>
            </div>
            <textarea rows={3} aria-label="或粘贴地点（每行一个）" placeholder="或粘贴地点，每行一个"
              disabled={locked} value={places} onChange={event => setPlaces(event.currentTarget.value)} />
            <div className="materials-fields">
              <label>物料来源
                <select value={source} disabled={locked} onChange={event => { setSource(event.target.value); setConsent(false) }}>
                  <option value="">暂不选择</option>
                  {options(sources)}
                </select>
              </label>
              <label>附加要求
                <input value={extra} maxLength={120} disabled={locked} placeholder="追加搜索词，如夜景"
                  onChange={event => setExtra(event.target.value)} />
              </label>
              <label>AI 筛选
                <select value={filter} disabled={locked} onChange={event => { setFilter(event.target.value); setConsent(false) }}>
                  <option value="">不筛选</option>
                  {options(filters)}
                </select>
              </label>
            </div>
            {!sources.some(item => enabled.includes(item.id)) && <small>可先整理任务清单。需要收集图片时，请在应用中心安装并启用物料来源驱动。</small>}
            {target && <label className="materials-consent">
              <input type="checkbox" checked={consent} disabled={locked} onChange={event => setConsent(event.target.checked)} />
              我确认有权使用这些图片，并允许将图片提交给{target.title}核验。
            </label>}
            <div className="app-toolbar-row">
              {queue?.active
                ? <button className="app-tool-button" disabled={busy} onClick={() => void perform(host.pause)}>
                    <LineIcon name="pause" />暂停</button>
                : <button className="app-tool-button materials-start"
                    disabled={busy || !pending || !source || (!!filter && !consent)}
                    onClick={() => void perform(() => host.start(selection, consent))}>
                    <LineIcon name="play" />{filter ? '开始核验' : '收集物料'}</button>}
              {jobs.some(job => job.status === 'failed') && <button className="app-tool-button" disabled={locked}
                onClick={() => void perform(host.retry)}>重试失败任务</button>}
              <div className="app-toolbar-end">
                <button className="app-tool-button" disabled={busy || !jobs.length}
                  onClick={() => void perform(() => host.exportResults())}><LineIcon name="download" />导出 CSV</button>
                {jobs.some(job => job.results.length) && <button className="app-tool-button" disabled={busy}
                  onClick={() => void perform(() => host.exportResults('history'))}>导出只读历史</button>}
              </div>
            </div>
            {readError && <p role="alert">{readError}</p>}
            {actionError && <p role="alert">{actionError}</p>}
          </div>
          {!jobs.length && <div className="app-preview-empty"><LineIcon name="list" />暂无任务</div>}
          <ul className="materials-queue">
            {jobs.map(job => {
              const driver = originalSource(job)
              return <li key={job.id}>
                <AdapterAlert job={job} />
                <details>
                  <summary>{job.place} · {statuses[job.status] ?? job.status}</summary>
                  {job.selection?.extra && <p>附加要求 · {job.selection.extra}</p>}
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
                    onClick={() => void perform(() => host.recover(job))}>读取原会话回复</button>}
                  {job.sources?.map((source, index) => <div key={index} className="signed-app-actions">
                    <span>图片 {index + 1} · {source.title || driver?.title || '物料'}</span>
                    <button className="app-tool-button" disabled={busy || !driver}
                      onClick={() => void perform(() => driver.service.openSource(source, false))}>打开笔记</button>
                    <button className="app-tool-button" disabled={busy || !driver}
                      onClick={() => void perform(() => driver.service.openSource(source, true))}>下载封面</button>
                  </div>)}
                  {job.results.map(result => <p key={result.index}>
                    图片 {result.index} · {result.result} · {result.confidence} · {result.reason}
                  </p>)}
                </details>
              </li>
            })}
          </ul>
        </div>
        {page === '成品生产' && <div className="production-panel" aria-label="成品生产" />}
        {page === '物料准备' && <footer className="app-content-footer">共 {jobs.length} 项　待处理 {pending} 项</footer>}
      </section>
    </div>
  )
}

export default function App() { return <AutoOaiApp host={locationHost} /> }
