import { LineIcon } from '@webos/ui/LineIcon'
import { observeApps, openImageResult } from '@webos/runtime-sdk/client'
import { sources, filters, generators, generationDriver, originalSource } from './src/drivers'
import { locationHost } from './src/host'
import { useEffect, useMemo, useRef, useState } from 'react'
import { placeLines, precheckPlaces } from './src/workflow-data'
import { canRecoverGeneration, type GenerationSelection, type Job, type Run, type Selection } from './src/state'

const pages = [['物料准备', 'folder'], ['成品生产', 'package']] as const
type LocationJob = Job
export type LocationQueue = { jobs: LocationJob[]; active: Run | null }

export type LocationHost = {
  read(): Promise<LocationQueue>
  subscribe(changed: () => void): () => void
  readPlaces(file: File): Promise<string[]>
  add(places: string[]): Promise<void>
  start(selection: Selection, consent: boolean): Promise<void>
  pause(): Promise<void>
  recover(job: Job): Promise<void>
  recoverGeneration(job: Job): Promise<void>
  resetUpload(id: string): Promise<void>
  retry(): Promise<void>
  exportResults(format?: 'history'): Promise<void>
}

const statuses = {
  pending: '待处理', running: '运行中', done: '完成', failed: '失败',
  uncertain: '待恢复', historical: '历史记录', review: '待核对', 'generation-review': '生图待核对',
}

const generationStages = { planned: '待提交', uploading: '上传中', submitting: '提交待核对', waiting: '生成中', done: '完成' }

function AdapterAlert({ job }: { job: LocationJob }) {
  if (!job.adapterIssue) return null
  const version = job.siteApplications?.find(app => app.id === job.adapterIssue)?.version
  const site = [...sources, ...filters, ...generators].find(driver => driver.id === job.adapterIssue)?.title ?? job.adapterIssue
  return <p role="alert">
    {job.error} 在应用中心检查{site}适配更新{version && `（任务使用 v${version}）`}。
  </p>
}

function AutoOaiApp({ host }: { host: LocationHost }) {
  const [page, setPage] = useState<string>('物料准备')
  const [enabled, setEnabled] = useState<string[]>([])
  const [source, setSource] = useState('')
  const [filter, setFilter] = useState('')
  const selectedFilter = useRef('')
  const [generation, setGeneration] = useState<GenerationSelection>()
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
    const filterAvailable = available.includes(selectedFilter.current)
    if (!filterAvailable) {
      selectedFilter.current = ''
      setFilter('')
    }
    setGeneration(value => {
      if (!value || !available.includes(value.driver)) return undefined
      return !filterAvailable && value.inputs === 'matched-high' ? { ...value, inputs: 'all' } : value
    })
    setConsent(false)
  }), [])

  const [queue, setQueue] = useState<LocationQueue>()
  const [places, setPlaces] = useState('')
  const [file, setFile] = useState<{ name: string; lines?: string[]; error?: string }>()
  async function selectFile(input: File) {
    const name = input.name
    setFile({ name })
    try {
      const lines = await host.readPlaces(input)
      setFile({ name, lines })
    } catch (failure) {
      setFile({ name, error: failure instanceof Error ? failure.message : String(failure) })
    }
  }
  const check = useMemo(() => precheckPlaces(placeLines(places).concat(file?.lines ?? []), queue?.jobs ?? []),
    [places, file, queue?.jobs])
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
const productionJobs = jobs.filter(job => job.selection?.generation || job.generations?.length
    || (job.status === 'pending' && queue?.active?.selection?.generation))
  const selection: Selection = { source, filter: filter || undefined, extra: extra.trim(), ...(generation && { generation }) }
  const models = generation ? generationDriver(generation.driver).service.models : []
  const model = models.find(item => item.id === generation?.settings.model)
  function changeGenerationDriver(id: string) {
    setConsent(false)
    if (!id) { setGeneration(undefined); return }
    const first = generationDriver(id).service.models[0]
    setGeneration({ driver: id, settings: { model: first.id, aspectRatio: first.ratios[0], imageCount: first.counts[0],
      imagePrompt: '根据参考图生成画面，保留主体和场景特征。' } })
  }
  function changeGenerationSettings(patch: Partial<GenerationSelection['settings']>) {
    setGeneration(value => value && ({ ...value, settings: { ...value.settings, ...patch } }))
    setConsent(false)
  }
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
                disabled={locked} onChange={event => {
                  const input = event.currentTarget.files?.[0]
                  if (input) void perform(() => selectFile(input))
                  else clearFile()
                }} />
              {file ? <button className="materials-file" title="移除文件" onClick={clearFile} disabled={locked}>
                {file.name} ×</button> : <small>Excel / CSV / TXT</small>}
              <button className="app-tool-button app-toolbar-end"
                disabled={locked || !queue || !!readError || (file && !file.lines) || !!check.tooLong || !check.fresh.length}
                onClick={() => void perform(async () => {
                  await host.add(check.fresh)
                  clearFile()
                  setPlaces('')
                })}><LineIcon name="add" />加入队列</button>
            </div>
            <textarea rows={3} aria-label="或粘贴地点（每行一个）" placeholder="或粘贴地点，每行一个"
              disabled={locked} value={places} onChange={event => setPlaces(event.currentTarget.value)} />
            {file && !file.lines
              ? <small role={file.error ? 'alert' : 'status'}>{file.error || '正在读取清单…'}</small>
              : (places || file) && <div role="status" aria-label="地点清单预检">
                <small>本地预检 · 非空地点 {check.nonempty} 个 · 空行 {check.blank} 行 · 重复 {check.duplicate} 个
                  {' · '}超过 300 字 {check.tooLong} 个 · 可用地点 {check.fresh.length + check.queued} 个</small>
                {check.queued > 0 && <div><small>队列中已有 {check.queued} 个，跳过后可新增 {check.fresh.length} 个。</small></div>}
                {check.tooLong > 0 && <div role="alert">
                  请将过长的地点改到 300 字以内，再加入队列。{check.tooLong > 8 && '仅显示前 8 项。'}
                  {check.examples.map((example, index) => <div key={index}>过长 · {example}</div>)}
                </div>}
              </div>}
            <div className="materials-fields">
              <label>物料来源
                <select value={source} disabled={locked} onChange={event => { setSource(event.target.value); setConsent(false) }}>
                  <option value="">暂不选择</option>
                  {options(sources)}
                </select>
              </label>
              <label>附加要求
                <input value={extra} maxLength={120} disabled={locked} placeholder="追加搜索词，如夜景"
                  onChange={event => { setExtra(event.target.value); setConsent(false) }} />
              </label>
              <label>AI 筛选
                <select value={filter} disabled={locked} onChange={event => {
                  const id = event.target.value
                  selectedFilter.current = id
                  setFilter(id); setConsent(false)
                  if (!id && generation?.inputs === 'matched-high') setGeneration(value => value && ({ ...value, inputs: 'all' }))
                }}>
                  <option value="">不筛选</option>
                  {options(filters)}
                </select>
              </label>
            </div>
            <label>图片生成
              <select value={generation?.driver ?? ''} disabled={locked} onChange={event => changeGenerationDriver(event.target.value)}>
                <option value="">不生成</option>{options(generators)}
              </select>
            </label>
            {generation && <div className="materials-fields">
              <label>输入图片<select value={generation.inputs ?? (filter ? 'matched-high' : 'all')} disabled={locked}
                onChange={event => { setGeneration(value => value && ({ ...value, inputs: event.target.value as 'all' | 'matched-high' })); setConsent(false) }}>
                <option value="all">全部采集图片</option>{filter && <option value="matched-high">匹配且置信度高</option>}
              </select></label>
              <label>生图模型<select value={generation.settings.model} disabled={locked} onChange={event => {
                const next = models.find(item => item.id === event.target.value);
                if (next) changeGenerationSettings({ model: next.id, aspectRatio: next.ratios[0], imageCount: next.counts[0] });
              }}>{models.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
              <label>比例<select value={generation.settings.aspectRatio} disabled={locked}
                onChange={event => changeGenerationSettings({ aspectRatio: event.target.value })}>
                {model?.ratios.map(value => <option key={value}>{value}</option>)}</select></label>
              <label>每图数量<select value={generation.settings.imageCount} disabled={locked}
                onChange={event => changeGenerationSettings({ imageCount: event.target.value })}>
                {model?.counts.map(value => <option key={value}>{value}</option>)}</select></label>
              <label>生图提示词<textarea maxLength={3000} value={generation.settings.imagePrompt} disabled={locked}
                onChange={event => changeGenerationSettings({ imagePrompt: event.target.value })} /></label>
              <small>每张选中的图片单独作为参考图提交，可能消耗网站积分。</small>
            </div>}
            {!sources.some(item => enabled.includes(item.id)) && <small>可先整理任务清单。需要收集图片时，请在应用中心安装并启用物料来源驱动。</small>}
            {(target || generation) && <label className="materials-consent">
              <input type="checkbox" checked={consent} disabled={locked} onChange={event => setConsent(event.target.checked)} />
              我确认有权使用这些图片。{target && `允许将图片提交给${target.title}核验。`}{generation && '允许将图片提交给所选生图驱动并使用网站积分。'}
            </label>}
            <div className="app-toolbar-row">
              {queue?.active
                ? <button className="app-tool-button" disabled={busy} onClick={() => void perform(host.pause)}>
                    <LineIcon name="pause" />暂停</button>
                : <button className="app-tool-button materials-start"
                    disabled={busy || !pending || !source || (!!filter || !!generation) && !consent || !!generation && !generation.settings.imagePrompt.trim()}
onClick={() => void perform(async () => {
                      await host.start(selection, consent)
                      if (selection.generation) setPage('成品生产')
                    })}>
                    <LineIcon name="play" />{generation ? '开始批量生产' : filter ? '开始核验' : '收集物料'}</button>}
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
                  {job.status === 'generation-review' && canRecoverGeneration(job) &&
                    <button className="app-tool-button" disabled={busy || !!queue.active}
                      onClick={() => void perform(() => host.recoverGeneration(job))}>查询已提交的生图任务</button>}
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
                  {job.generations?.map(item => <div key={item.index}>图片 {item.index} 生图 · {generationStages[item.stage]}
                    {item.remoteId && <span> · {item.remoteId}</span>}
                    {item.images?.map((url, index) => <button key={index} className="app-tool-button"
                      onClick={() => void perform(() => openImageResult(url))}>打开成品 {index + 1}</button>)}
                  </div>)}
                </details>
              </li>
            })}
          </ul>
        </div>
        {page === '成品生产' && <div className="production-panel" aria-label="成品生产">
          <div className="app-preview-toolbar"><div className="app-toolbar-row">
            <strong>生产任务</strong>
            {queue?.active && <button className="app-tool-button app-toolbar-end" disabled={busy} onClick={() => void perform(host.pause)}>
              <LineIcon name="pause" />暂停</button>}
          </div></div>
          {!productionJobs.length && <div className="app-preview-empty"><LineIcon name="package" />在物料准备中选择图片生成，再开始批量生产。</div>}
          <ul className="materials-queue">{productionJobs.map(job => <li key={job.id}>
            <details open><summary>{job.place} · {statuses[job.status]}</summary>
              <AdapterAlert job={job} />
              {job.error && !job.adapterIssue && <p role="alert">{job.error}</p>}
              {job.status === 'pending' && <p>等待采集封面</p>}
              {job.status === 'running' && !job.generations?.length && <p>{job.phase === 'generation-check'
                ? '正在确认生图输入' : job.phase === 'search' || job.phase === 'images' ? '正在准备封面' : '正在核验封面'}</p>}
              {job.status === 'done' && job.generations?.length === 0 && <p>没有符合筛选条件的参考图，本次未提交生图。</p>}
              {job.status === 'done' && !job.generations && <p>已保存核验结果，本次未提交生图。</p>}
              {(job.status === 'uncertain' || job.status === 'review' || job.status === 'failed') &&
                <button className="app-tool-button" onClick={() => setPage('物料准备')}>前往物料准备处理</button>}
              {job.generations?.map(item => <div key={item.index}>
                图片 {item.index} · {generationStages[item.stage]}
                {item.remoteId && <span> · {item.remoteId}</span>}
                {item.images?.map((url, index) => <button key={index} className="app-tool-button"
                  onClick={() => void perform(() => openImageResult(url))}>打开成品 {index + 1}</button>)}
              </div>)}
              {job.status === 'generation-review' && canRecoverGeneration(job) &&
                <button className="app-tool-button" disabled={busy || !!queue?.active}
                  onClick={() => void perform(() => host.recoverGeneration(job))}>查询已提交任务</button>}
            </details>
          </li>)}</ul>
          {readError && <p role="alert">{readError}</p>}
          {actionError && <p role="alert">{actionError}</p>}
        </div>}
        {page === '物料准备' && <footer className="app-content-footer">共 {jobs.length} 项　待处理 {pending} 项</footer>}
      </section>
    </div>
  )
}

export default function App() { return <AutoOaiApp host={locationHost} /> }
