import { modules } from '@product/desktop'
import { appIncompatibility, observeApps, type AppDirectoryState } from '@webos/runtime-sdk/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LineIcon } from '@webos/ui/LineIcon';
import {
  authorizeLaunch, installApp, prepareApp, refreshCatalog, setAppState,
  type InstallCandidate,
} from '@kernel/packages';
import type { Catalog, Entry } from '@kernel/protocol';
import { capabilityLabels } from '@kernel/capabilities';
import { createSandboxRuns } from './sandboxRuns';
import { runSandboxApp } from '@kernel/sandbox';
import { compareVersions } from '@kernel/versions';
import { getDesktopApp, isBuiltin } from '@os/system/shell/apps/appRegistry';
import { useWindowStore } from '@os/system/shell/windows/windowStore';

type StoreView = 'all' | 'latest' | 'installed';
const categories = ['影音娱乐', '摄影录像', 'AI', '下载', '备份同步', '开发工具', '实用效率', '生活', '游戏', '驱动', '设置'];
const hiddenApp = (id: string) => isBuiltin(id) || id === 'kernel' || id === 'host-capabilities';
const siteAdapterIds = new Set(modules.filter(m => m.runtime === 'site-adapter').map(m => m.id));
function appCategory(entry: Entry) { return modules.find(m => m.id === entry.id)?.category ?? '实用效率'; }
function appTitle(entry: Entry) { return modules.find(m => m.id === entry.id)?.title ?? entry.title; }
function appDescription(entry: Entry) { return modules.find(m => m.id === entry.id)?.description ?? entry.description; }
function message(error: unknown) { return error instanceof Error ? error.message : String(error); }

function AppIcon({ entry, size = 'small' }: { entry: Entry; size?: 'small' | 'large' }) {
  const icon = modules.find(module => module.id === entry.id)?.icon;
  if (icon) return <img className={`signed-app-icon signed-app-icon--${size}`} src={icon} alt="" />;
  return <span className={`signed-app-icon signed-app-icon--fallback signed-app-icon--${size}`} aria-hidden="true"><LineIcon name="app" /></span>;
}

function SecurityPreview({ entry }: { entry: Entry }) {
  return <div className="signed-app-security-preview" aria-label="安全中心应用预览">
    <div className="signed-app-security-preview-heading">
      <AppIcon entry={entry} size="large" />
      <div><strong>安全能力概览</strong><span>工作台本地运行</span></div>
    </div>
    <div className="signed-app-security-preview-grid">
      <div><span className="signed-app-security-dot" /><strong>隔离运行</strong><small>独立沙箱</small></div>
      <div><span className="signed-app-security-dot" /><strong>按需授权</strong><small>能力范围可见</small></div>
      <div><span className="signed-app-security-dot" /><strong>合成记录</strong><small>仅用于验证访问</small></div>
    </div>
    <p>安全中心展示扩展工作台提供的沙箱与授权状态，不会扫描设备文件或真实浏览数据。</p>
  </div>;
}

export default function AppCenter() {
  const openWindow = useWindowStore(state => state.openWindow);
  const [catalog, setCatalog] = useState<Catalog>();
  const [installed, setInstalled] = useState<AppDirectoryState>();
  const [catalogError, setCatalogError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [view, setView] = useState<StoreView>('all');
  const [category, setCategory] = useState('全部');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [candidate, setCandidate] = useState<InstallCandidate>();
  const [busy, setBusy] = useState(false);
  const [, renderRuns] = useState(0);
  const [runs] = useState(() => createSandboxRuns(() => renderRuns(n => n + 1)));
  const textInput = useRef<HTMLTextAreaElement>(null);
  const changing = useRef(false);
  const consentButton = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const consentTrigger = useRef<{ button: HTMLButtonElement; card: Element | null }>(null);

  async function refresh() {
    setCatalogError('');
    try {
      const latest = await refreshCatalog();
      setCatalog(latest);
      setCandidate(previous => {
        if (!previous) return;
        const { id, manifestSha256 } = previous.artifact.entry;
        if (!latest.revokedManifestDigests.includes(manifestSha256)
          && latest.apps.some(entry => entry.id === id && entry.manifestSha256 === manifestSha256)) return previous;
      });
    }
    catch (error) { setCatalog(undefined); setCatalogError(message(error)); }
  }

  useLayoutEffect(() => {
    if (busy) return;
    if (candidate) {
      consentButton.current?.focus();
    } else if (consentTrigger.current) {
      const { button, card } = consentTrigger.current;
      consentTrigger.current = null;
      const cardAction = card?.isConnected ? card.querySelector<HTMLButtonElement>('button:not(:disabled)') : null;
      const target = button.isConnected && !button.disabled ? button : cardAction ?? refreshButton.current;
      target?.focus();
    }
  }, [busy, candidate]);

  async function perform(action: () => Promise<void>) {
    if (changing.current) return;
    changing.current = true;
    setBusy(true);
    setFeedback('');
    try { await action(); }
    catch (error) { setFeedback(message(error)); }
    finally { changing.current = false; setBusy(false); }
  }

  useEffect(() => {
    const unsubscribe = observeApps(state => {
      runs.reconcile(state);
      setInstalled(state);
    }, error => setFeedback(message(error)));
    void perform(refresh);
    return () => {
      unsubscribe();
      runs.clear();
    };
  }, []);

  async function launch(entry: Entry, input?: string) {
    const desktop = getDesktopApp(entry.id);
    if (desktop) { openWindow(desktop.id); return; }
    await runs.launch(entry, async signal => {
      const authorized = await authorizeLaunch(entry.id);
      signal.throwIfAborted();
      if (authorized.app.entry.manifestSha256 !== entry.manifestSha256) throw new Error('应用版本已变化，请重新运行。');
      const request = { ...authorized, input };
      return runSandboxApp(request, signal);
    });
  }

  const records = installed?.apps ?? [];
  const online = (catalog?.apps ?? []).filter(entry => !hiddenApp(entry.id));
  const allEntries = new Map(online.map(entry => [entry.id, entry]));
  for (const app of records) if (!hiddenApp(app.entry.id) && !allEntries.has(app.entry.id)) allEntries.set(app.entry.id, app.entry);
  const installedEntries = new Map(records.map(app => [app.entry.id, app.entry]));
  const entries = view === 'installed' ? installedEntries : new Map(allEntries);
  const latestIds = new Set([...online].sort((left, right) => compareVersions(right.version, left.version)).slice(0, 3).map(entry => entry.id));
  const filteredEntries = [...entries.values()].filter(entry => {
    if (view === 'latest' && !latestIds.has(entry.id)) return false;
    if (category !== '全部' && appCategory(entry) !== category) return false;
    const haystack = `${appTitle(entry)} ${appDescription(entry)} ${entry.id} ${appCategory(entry)}`.toLocaleLowerCase();
    return haystack.includes(query.trim().toLocaleLowerCase());
  });
  const detail = selectedId ? allEntries.get(selectedId) ?? installedEntries.get(selectedId) : undefined;
  const securityCenter = online.find(entry => entry.id === 'sandbox-sample') ?? allEntries.get('sandbox-sample');

  function setStoreView(next: StoreView) {
    setSelectedId('');
    setView(next);
    setCategory('全部');
  }

  function prepareInstall(entry: Entry, button: HTMLButtonElement) {
    const available = online.find(item => item.id === entry.id);
    if (!available || busy || candidate) return;
    void perform(async () => {
      const next = await prepareApp(available);
      consentTrigger.current = { button, card: button.closest('.signed-app-card, .signed-app-detail') };
      setCandidate(next);
    });
  }

  function appActions(entry: Entry, inDetail = false) {
    const local = records.find(app => app.entry.id === entry.id);
    const available = online.find(app => app.id === entry.id);
    const revoked = Boolean(local && installed?.revoked.includes(local.entry.manifestSha256));
    const offer = Boolean(available && !catalog?.revokedManifestDigests.includes(available.manifestSha256)
      && local?.entry.version !== available.version);
    const reason = offer && appIncompatibility(available!);
    const view = available && available.manifestSha256 === local?.entry.manifestSha256
      ? (available as Entry & { view?: { version: number; rows: number; placeholder: string } }).view : undefined;
    return <div className={`signed-app-actions${inDetail ? ' signed-app-actions--detail' : ''}`}>
      {reason && <span className="signed-app-install-state" title={reason}>{inDetail ? reason : '不兼容'}</span>}
      {offer && !reason && <button className="app-tool-button signed-app-primary" type="button" disabled={busy || !!candidate}
        aria-label={local ? `更新${appTitle(entry)}至 ${available!.version}` : `安装${appTitle(entry)}`}
        onClick={event => prepareInstall(available!, event.currentTarget)}>{local ? inDetail ? `更新至 ${available!.version}` : '更新' : '安装'}</button>}
      {local && <>
        {local.grants.includes('input.text') && !inDetail && <button className="app-tool-button" type="button"
          onClick={() => setSelectedId(entry.id)}>输入文本</button>}
        {local.grants.includes('input.text') && inDetail && <textarea ref={textInput} key={local.entry.manifestSha256}
          aria-label="本次运行的文本" placeholder={view?.version === 1 ? view.placeholder : '每行输入一项'}
          maxLength={32768} rows={view?.version === 1 ? view.rows : 5} />}
        {!siteAdapterIds.has(entry.id) && (!local.grants.includes('input.text') || inDetail) && <button className="app-tool-button" type="button" disabled={busy || runs.get(entry.id)?.pending || !local.enabled || revoked || !!catalogError}
          onClick={() => void launch(local.entry, local.grants.includes('input.text') ? textInput.current?.value : undefined)}>{getDesktopApp(entry.id) ? '打开' : '运行'}</button>}
        <button className="app-tool-button signed-app-manage" type="button" disabled={busy || !!candidate || revoked && !local.enabled}
          onClick={() => void perform(async () => {
            await setAppState(entry.id, local.enabled ? 'disable' : 'enable');
          })}>{local.enabled ? '停用' : '启用'}</button>
        <button className="app-tool-button signed-app-manage" type="button" disabled={busy || !!candidate}
          onClick={() => void perform(async () => {
            await setAppState(entry.id, 'remove');
            setFeedback('应用已卸载。');
          })}>卸载</button>
      </>}
      {local && inDetail && <span className="signed-app-install-state">{revoked ? '版本已撤销' : siteAdapterIds.has(entry.id) && local.enabled ? '已安装，可供应用使用' : local.enabled ? '已安装' : '已停用'}</span>}
    </div>;
  }

  return <div className="app-preview store-preview signed-app-center">
    <aside className="app-preview-side" aria-label="应用分类">
      <nav className="app-preview-nav">
        <label className="app-search signed-app-search"><LineIcon name="search" /><input aria-label="搜索应用" placeholder="搜索" value={query} onChange={event => {
          setSelectedId('');
          setQuery(event.currentTarget.value);
        }} /></label>
        <button type="button" className="app-preview-nav-item" aria-current={view === 'all' ? 'true' : undefined} onClick={() => setStoreView('all')}>
          <LineIcon name="app" />全部应用
        </button>
        <button type="button" className="app-preview-nav-item" aria-current={view === 'latest' ? 'true' : undefined} onClick={() => setStoreView('latest')}>
          <LineIcon name="clock" />最新发布
        </button>
        <button type="button" className="app-preview-nav-item" aria-current={view === 'installed' ? 'true' : undefined} onClick={() => setStoreView('installed')}>
          <LineIcon name="package" />已安装
        </button>
        <span className="signed-app-category-heading">分类</span>
        {categories.map(item => <button key={item} type="button" className="app-preview-nav-item" aria-current={view === 'all' && category === item ? 'true' : undefined}
          onClick={() => { setSelectedId(''); setView('all'); setCategory(item); }}><LineIcon name={item === '下载' ? 'download' : item === '设置' ? 'gear' : 'app'} />{item}</button>)}
      </nav>
      <div className="app-side-footer app-side-footer--border"><LineIcon name="check" />签名应用目录</div>
    </aside>
    <section className="app-preview-content" aria-label="uNAS 应用目录">
      <header className="signed-app-toolbar">
        <strong>应用中心{detail ? ` / ${appTitle(detail)}` : ''}</strong>
        <button ref={refreshButton} className="app-tool-button" type="button" disabled={busy} onClick={() => void perform(refresh)}><LineIcon name="refresh" />刷新目录</button>
      </header>
      {runs.list().filter(run => !detail || detail.id === run.entry.id).map(({ entry, pending, error, output }) =>
        <section key={entry.id} className="signed-app-result" aria-label={`${appTitle(entry)}运行结果`}>
          <strong>{appTitle(entry)}</strong>
          {pending && <div role="status">应用正在启动或运行…
            <button className="app-tool-button" type="button" onClick={() => runs.stop(entry.id)}>停止运行</button>
          </div>}
          {error && <p role="alert">{error}</p>}
          {output && <><strong>{output.title}</strong><ul>{output.rows.map((row, index) => <li key={index}>{row}</li>)}</ul></>}
        </section>)}
      {catalogError && <p role="alert" className="signed-app-error">{catalogError}</p>}
      {feedback && <p role="status" className="signed-app-feedback">{feedback}</p>}
      {candidate && <section className="signed-app-consent" role="alertdialog" aria-label="应用权限" aria-describedby="app-capabilities">
        <strong>{candidate.artifact.entry.title} {candidate.artifact.entry.version}</strong>
        <p id="app-capabilities">{candidate.capabilities.length ? candidate.capabilities.map(cap => capabilityLabels[cap]).join('、') : '此版本无需宿主权限。'}</p>
        <div className="signed-app-actions">
          <button type="button" className="app-tool-button signed-app-primary" disabled={busy} onClick={() => void perform(async () => {
            await installApp(candidate, candidate.capabilities);
            setCandidate(undefined);
            setFeedback('应用版本安装成功。');
          })}>{candidate.capabilities.length ? '授权并安装' : '确认安装'}</button>
          <button ref={consentButton} type="button" className="app-tool-button" disabled={busy} onClick={() => {
            setCandidate(undefined);
            setFeedback('已拒绝授权，安装已取消。');
          }}>拒绝授权</button>
        </div>
      </section>}

      {detail ? <div className="signed-app-detail">
        <button type="button" className="signed-app-back" onClick={() => setSelectedId('')}><LineIcon name="arrowLeft" />返回应用列表</button>
        <section className="signed-app-detail-hero">
          <AppIcon entry={detail} size="large" />
          <div className="signed-app-detail-heading"><h1>{appTitle(detail)}</h1><span>{appCategory(detail)}</span>
            {appActions(detail, true)}
          </div>
        </section>
        <dl className="signed-app-detail-meta">
          <div><dt>开发者</dt><dd>uNAS</dd></div>
          <div><dt>发布来源</dt><dd>签名应用目录</dd></div>
          <div><dt>当前版本</dt><dd>{detail.version}</dd></div>
        </dl>
        <h2>应用介绍</h2>
        {detail.id === 'sandbox-sample' ? <SecurityPreview entry={detail} /> : <div className="signed-app-generic-preview">
          <AppIcon entry={detail} size="large" /><strong>{appTitle(detail)}</strong><span>{appCategory(detail)}</span>
        </div>}
        <p className="signed-app-detail-description">{appDescription(detail)}</p>
        {detail.id === 'sandbox-sample' && <p className="signed-app-detail-note">此应用仅展示扩展工作台的隔离执行与权限能力，不提供病毒扫描或 NAS 文件扫描。</p>}
      </div> : <>
        {view === 'all' && category === '全部' && !query && securityCenter && <button type="button" className="signed-app-feature" onClick={() => setSelectedId(securityCenter.id)}>
          <div className="signed-app-feature-copy"><span>uNAS 精选应用</span><strong>安全中心</strong><p>查看沙箱与浏览器能力状态，了解每个应用获得的授权范围。</p><em>查看应用详情 <LineIcon name="arrowRight" /></em></div>
          <div className="signed-app-feature-art"><AppIcon entry={securityCenter} size="large" /><div><strong>隔离运行</strong><strong>按需授权</strong><strong>本地执行</strong></div></div>
        </button>}
        <div className="signed-app-section-heading"><h1>{view === 'installed' ? '已安装' : view === 'latest' ? '最新发布' : category === '全部' ? '全部应用' : category}</h1><span>{filteredEntries.length}</span></div>
        {!filteredEntries.length && !catalogError && <p className="signed-app-feedback">{busy ? '正在读取签名目录…' : view === 'installed' ? '暂无已安装应用。' : '没有符合条件的应用。'}</p>}
        <ul className="signed-app-list">
          {filteredEntries.map(entry => {
            const local = records.find(app => app.entry.id === entry.id);
            const revoked = Boolean(local && installed?.revoked.includes(local.entry.manifestSha256));
            const name = appTitle(entry);
            const status = revoked ? '已撤销' : local?.enabled ? '已启用' : '已停用';
            return <li key={entry.id} className="signed-app-card" data-installed={!!local || undefined}>
              <AppIcon entry={entry} />
              <div className="signed-app-card-heading">
                <button type="button" className="signed-app-card-main" aria-label={`查看${name}详情`} title={name} onClick={() => setSelectedId(entry.id)}>
                  {name}
                </button>
                {local && <span className="signed-app-card-version" title={`已安装 ${local.entry.version} · ${status}`} data-revoked={revoked || undefined}>
                  <span>已安装 {local.entry.version} · </span>{status}
                </span>}
              </div>
              <div className="signed-app-card-bottom">
                {!local && <small>{appCategory(entry)}</small>}
                {appActions(entry)}
              </div>
              {modules.some(module => module.id === entry.id) && <span className="signed-app-corner" aria-hidden="true">W</span>}
            </li>;
          })}
        </ul>
      </>}
    </section>
  </div>;
}
