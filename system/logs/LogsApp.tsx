import { useEffect, useRef, useState } from 'react'
import { diagnostics, type DiagnosticConnection, type DiagnosticEntry } from '@webos/runtime-sdk/client'
import { LineIcon } from '@webos/ui/LineIcon'

const eventLabels: Record<string, string> = {
  'search-started': '开始搜索图片',
  'search-response': '收到搜索响应',
  'search-completed': '已匹配五张图文封面',
  'search-failed': '搜索图片失败',
  'image-read-failed': '图片读取失败',
  'task-failed': '任务失败',
}

const codeLabels: Record<string, string> = {
  'response-invalid': '响应无效',
  'driver-check': '签名驱动检查失败',
  'page-changed': '无法确认任务页或页面状态',
  'response-timeout': '等待响应超时',
  'cover-link-mismatch': '封面和笔记链接未匹配',
  'image-download': '无法下载或解码封面',
  other: '其他错误',
}

function moduleName(module: string) {
  return module === 'xhs-adapter' ? '小红书' : module === 'location-check' ? 'AutoOAI' : module
}

const levelNames = { normal: '普通', warning: '警告', error: '错误' }
const formatTime = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium' })

function eventText(entry: DiagnosticEntry) {
  const label = eventLabels[entry.event] ?? entry.event
  const details = [entry.code && codeLabels[entry.code], entry.status ? `HTTP ${entry.status}` : '',
    entry.durationMs !== undefined && `${(entry.durationMs / 1000).toFixed(1)} 秒`].filter(Boolean)
  return details.length ? `${label} · ${details.join(' · ')}` : label
}

function csvCell(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}

export default function LogsApp() {
  const [entries, setEntries] = useState<DiagnosticEntry[]>([])
  const [level, setLevel] = useState('all')
  const [module, setModule] = useState('all')
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(50)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [more, setMore] = useState(false)
  const [connection, setConnection] = useState<DiagnosticConnection>()
  const [reader, setReader] = useState('')
  const [connectionError, setConnectionError] = useState('')
  const [authorizing, setAuthorizing] = useState(false)
  const revision = useRef(0)
  const refreshRef = useRef<() => Promise<void>>(undefined)

  useEffect(() => {
    let closed = false
    let running = false
    async function refresh() {
      if (running) return
      running = true
      const current = revision.current
      try {
        const result = await diagnostics.read()
        if (!closed && current === revision.current) {
          setEntries(result.reverse())
          setError('')
        }
      } catch {
        if (!closed && current === revision.current) setError('无法读取日志，请检查 WebKernel 是否已更新。')
      } finally {
        running = false
        if (!closed) setReady(true)
      }
    }
    refreshRef.current = refresh
    void refresh()
    const timer = window.setInterval(() => { if (!document.hidden) void refresh() }, 3000)
    return () => { closed = true; window.clearInterval(timer) }
  }, [])

  const modules = new Set(entries.map(entry => entry.module))
  if (module !== 'all') modules.add(module)
  const filtered = entries.filter(entry => (level === 'all' || (entry.level ?? 'normal') === level)
    && (module === 'all' || entry.module === module))
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  async function clear() {
    try {
      await diagnostics.clear()
      revision.current++
      setEntries([])
      setPage(0)
      setModule('all')
      setError('')
    } catch {
      setError('无法清空日志')
    } finally {
      setClearing(false)
    }
  }

  async function openConnection() {
    setMore(false)
    try {
      const current = await diagnostics.connection()
      setConnection(current)
      setReader(current.reader)
      setConnectionError('')
    } catch {
      setError('无法读取扩展连接设置')
    }
  }

  async function authorize(value: string) {
    if (!connection || authorizing) return
    setAuthorizing(true)
    try {
      const current = await diagnostics.authorize(value, connection.revision)
      setConnection(current)
      setReader(current.reader)
      setConnectionError(current.updated ? '' : '授权已在其他窗口更改，请核对后重试。')
    } catch (cause) {
      setConnectionError(cause instanceof Error ? cause.message : '无法保存授权')
    } finally {
      setAuthorizing(false)
    }
  }

  function exportLogs() {
    setMore(false)
    const rows = [['等级', '模块', '时间', '用户', '事件'], ...filtered.map(entry => [
      levelNames[entry.level ?? 'normal'], moduleName(entry.module), formatTime.format(entry.at), 'system', eventText(entry),
    ])]
    const blob = new Blob(['\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const address = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = address
    anchor.download = 'unas-logs.csv'
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(address), 1000)
  }

  return (
    <main className="logs-app" aria-label="系统日志">
      <div className="logs-toolbar">
        <label>等级
          <select aria-label="等级" value={level} onChange={event => { setLevel(event.target.value); setPage(0) }}>
            <option value="all">全部</option><option value="normal">普通</option>
            <option value="warning">警告</option><option value="error">错误</option>
          </select>
        </label>
        <label>模块
          <select aria-label="模块" value={module} onChange={event => { setModule(event.target.value); setPage(0) }}>
            <option value="all">全部</option>
            {[...modules].map(id => <option key={id} value={id}>{moduleName(id)}</option>)}
          </select>
        </label>
        <div className="logs-toolbar-actions">
          <button type="button" disabled={!entries.length} onClick={() => setClearing(true)}><LineIcon name="trash" />清空</button>
          <button type="button" aria-expanded={more} onClick={() => setMore(value => !value)}><LineIcon name="more" />更多</button>
          {more && <div className="logs-menu">
            <button type="button" onClick={exportLogs} disabled={!filtered.length}><LineIcon name="download" />导出 CSV</button>
            <button type="button" onClick={() => void openConnection()}><LineIcon name="external" />扩展连接</button>
          </div>}
        </div>
      </div>

      <section className="logs-table-wrap" aria-label="日志列表">
        <table className="logs-table">
          <thead><tr><th>等级</th><th>模块</th><th>时间</th><th>用户</th><th>事件</th></tr></thead>
          <tbody>
            {visible.map(entry => <tr key={entry.sequence}>
              <td><span className={`logs-level logs-level--${entry.level ?? 'normal'}`}>{levelNames[entry.level ?? 'normal']}</span></td>
              <td>{moduleName(entry.module)}</td>
              <td>{formatTime.format(entry.at)}</td>
              <td>system</td>
              <td>{eventText(entry)}</td>
            </tr>)}
          </tbody>
        </table>
        {!visible.length && <div className="logs-empty" role="status">{error || (!ready ? '正在读取日志…' : entries.length ? '暂无符合条件的日志' : '暂无日志')}</div>}
      </section>

      <footer className="logs-footer">
        <span className="logs-count"><button type="button" aria-label="刷新日志" onClick={() => void refreshRef.current?.()}><LineIcon name="refresh" /></button>共 {filtered.length} 项{error && visible.length ? ` · ${error}` : ''}</span>
        <div className="logs-pagination">
          <button type="button" aria-label="上一页" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><LineIcon name="arrowLeft" /></button>
          <span aria-current="page">{currentPage + 1}</span>
          <button type="button" aria-label="下一页" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}><LineIcon name="arrowRight" /></button>
          <label>每页条数
            <select value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(0) }}>
              <option>20</option><option>50</option><option>100</option>
            </select>
          </label>
          <label className="logs-jump">跳至
            <input aria-label="跳至页码" type="number" min="1" max={pageCount} disabled={pageCount === 1}
              key={currentPage} onKeyDown={event => {
                if (event.key !== 'Enter') return
                const target = event.currentTarget.valueAsNumber
                if (Number.isInteger(target) && target >= 1 && target <= pageCount) setPage(target - 1)
              }} />页
          </label>
        </div>
      </footer>
      {clearing && <section className="logs-panel" aria-label="确认清空日志">
        <strong>清空全部诊断日志？</strong>
        <div><button type="button" onClick={() => setClearing(false)}>取消</button><button type="button" onClick={() => void clear()}>确认清空</button></div>
      </section>}
      {connection && <section className="logs-panel" aria-label="扩展连接设置">
        <strong>扩展连接</strong>
        <label>WebKernel 扩展 ID<input value={connection.extensionId} readOnly /></label>
        <label>获准读取日志的扩展 ID<input value={reader} onChange={event => setReader(event.target.value)} maxLength={32} disabled={authorizing} /></label>
        {connectionError && <p role="alert">{connectionError}</p>}
        <div><button type="button" disabled={authorizing} onClick={() => setConnection(undefined)}>关闭</button>
          <button type="button" disabled={authorizing || !connection.reader} onClick={() => void authorize('')}>撤销授权</button>
          <button type="button" disabled={authorizing || !reader.trim() || reader.trim() === connection.reader} onClick={() => void authorize(reader.trim())}>保存授权</button></div>
      </section>}
    </main>
  )
}
