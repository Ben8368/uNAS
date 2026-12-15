import { useEffect, useState } from 'react'
import { activeInstances, system, type Status } from '@webos/runtime-sdk/client'
import { modules } from '@product/desktop'
import { LineIcon } from '@webos/ui/LineIcon'

export function KernelControls() {
  const [status, setStatus] = useState<Status>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(true)
  function failed(error: unknown) { setNotice(error instanceof Error ? error.message : '操作失败。') }
  useEffect(() => {
    let live = true
    void system.status().then(next => { if (live) setStatus(next) })
      .catch(error => { if (live) failed(error) })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [])
  async function act(work: () => Promise<void>) {
    setBusy(true)
    setNotice('')
    try { await work() } catch (error) { failed(error) } finally { setBusy(false) }
  }
  const instances = status ? activeInstances(status) : []
  return <div className="system-settings-kernel">
    <header className="system-settings-heading">
      <div><span>系统设置</span><h1>内核状态</h1></div>
      <button type="button" disabled={busy} onClick={() => void act(async () => setStatus(await system.status()))}>刷新实例</button>
    </header>
    {status && <div className="system-settings-grid">
      <section className="system-settings-card">
        <h2><LineIcon name="activity" />运行信息</h2>
        <div className="system-settings-rows">
          <div className="system-settings-row">进程启动时间<time>{new Date(status.startedAt).toLocaleString()}</time></div>
          <div className="system-settings-row">任务租约<span>{status.leases}</span></div>
          <div className="system-settings-row">恢复闹钟<span>{status.watchdogs}</span></div>
        </div>
      </section>
      <section className="system-settings-card">
        <h2><LineIcon name="gear" />调度与诊断</h2>
        <label className="system-settings-row">调度策略<select disabled={busy} value={status.policy} onChange={event => {
          const value = event.target.value
          void act(async () => setStatus(await system.setPolicy(value as Status['policy'])))
        }}><option value="eco">节能</option><option value="balanced">平衡</option><option value="performance">性能</option></select></label>
        <button type="button" disabled={busy} onClick={() => void act(async () => {
          setStatus(await system.copyDiagnostics())
          setNotice('已复制内核诊断。')
        })}>复制诊断</button>
      </section>
      <section className="system-settings-card system-settings-instances">
        <h2><LineIcon name="app" />活动实例（{instances.length}）</h2>
        <div className="system-settings-rows">
          {instances.map(instance => <div key={instance.instanceId} className="system-settings-row kernel-instance">
            <span>{{ window: '窗口', task: '后台', sandbox: '沙箱' }[instance.kind]} · {modules.find(app => app.id === instance.appId)?.title ?? instance.appId}</span>
            <span className="system-settings-row-status">{instance.state === 'suspended' ? '已挂起' : '运行中'}</span>
          </div>)}
          {!instances.length && '暂无活动实例'}
        </div>
      </section>
    </div>}
    <div role="status">{!status && busy ? '正在读取内核状态…' : notice}</div>
  </div>
}
