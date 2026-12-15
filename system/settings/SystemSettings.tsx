import { LineIcon } from '@webos/ui/LineIcon'
import { useEffect, useState, type ReactNode } from 'react'
import { system } from '@webos/runtime-sdk/client'
import { useInstalledApps } from '../shell/apps/AppAccess'
import { KernelControls } from './KernelControls'

const navigation = [
  ['设备信息', 'package'], ['用户管理', 'user'], ['存储空间管理', 'folder'], ['硬盘信息', 'package'],
  ['网络设置', 'share'], ['远程访问', 'external'], ['SSH', 'external'], ['安全性', 'check'],
  ['文件共享协议', 'share'], ['许可证', 'check'], ['通知设置', 'activity'], ['硬件和电源', 'gear'],
  ['内核状态', 'activity'], ['更新和还原', 'refresh'], ['应用', 'app'],
] as const

type SettingRow = { label: string; value: string; detail?: string; status?: string }
type SettingCardData = { title: string; icon: Parameters<typeof LineIcon>[0]['name']; layout?: 'list' | 'metrics'; rows: SettingRow[] }
type SettingPageData = { description: string; cards: SettingCardData[] }

const detailPages: Record<string, SettingPageData> = {
  用户管理: { description: '管理设备用户、用户组与登录权限。', cards: [
    { title: '用户账户', icon: 'user', layout: 'list', rows: [
      { label: '管理员', value: 'admin', detail: '本地管理员 · 当前账户', status: '正常' },
      { label: '日常用户', value: 'umi', detail: '标准用户 · 本地账户', status: '正常' },
      { label: '访客', value: 'guest', detail: '访客账户', status: '已停用' },
    ] },
    { title: '用户组', icon: 'app', layout: 'list', rows: [
      { label: 'administrators', value: '2 位用户', detail: '拥有设备管理权限' },
      { label: 'users', value: '1 位用户', detail: '可访问个人文件与已授权应用' },
    ] },
    { title: '登录与安全', icon: 'check', rows: [
      { label: '双重验证', value: '未配置', detail: '为账户登录增加额外验证' },
      { label: '最近登录', value: '今天 22:14', detail: '本地网络 · Windows 客户端' },
    ] },
  ] },
  存储空间管理: { description: '查看存储池、卷与共享文件夹的空间使用情况。', cards: [
    { title: '存储池', icon: 'package', layout: 'list', rows: [
      { label: '存储池 1', value: '正常', detail: '单盘 · 基本模式', status: '健康' },
      { label: '可用空间', value: '880 GB', detail: '已使用 120 GB / 总容量 1 TB' },
    ] },
    { title: '卷信息', icon: 'folder', layout: 'metrics', rows: [
      { label: '总容量', value: '1 TB' }, { label: '已使用', value: '120 GB' }, { label: '可用', value: '880 GB' },
    ] },
    { title: '共享文件夹', icon: 'share', layout: 'list', rows: [
      { label: 'homes', value: '32 GB', detail: '用户个人目录' },
      { label: '共有文件', value: '68 GB', detail: '已分配读写权限' },
      { label: '应用数据', value: '20 GB', detail: '系统与应用使用' },
    ] },
  ] },
  硬盘信息: { description: '查看已安装硬盘的型号、健康状态与运行信息。', cards: [
    { title: '硬盘 1', icon: 'package', layout: 'list', rows: [
      { label: '型号', value: 'NVMe SSD 1 TB', detail: '系统盘 · PCIe 4.0' },
      { label: '健康状态', value: '未检测', detail: '示例硬盘，未执行检查' },
      { label: '温度 / 通电时间', value: '38 °C / 126 小时' },
      { label: '容量 / 序列号', value: '953.9 GB / **** 7K2P' },
    ] },
    { title: '硬盘 2', icon: 'package', layout: 'list', rows: [
      { label: '型号', value: 'SATA HDD 1 TB', detail: '数据盘 · SATA 6 Gb/s' },
      { label: '健康状态', value: '未检测', detail: '示例硬盘，未执行检查' },
      { label: '温度 / 通电时间', value: '31 °C / 842 小时' },
      { label: '容量 / 序列号', value: '931.5 GB / **** 3M8Q' },
    ] },
  ] },
  网络设置: { description: '查看网络接口与当前连接参数。', cards: [
    { title: '网络接口', icon: 'share', layout: 'list', rows: [
      { label: 'Ethernet 1', value: '已连接', detail: '1 Gbps · 自动获取地址', status: '在线' },
      { label: 'IPv4 地址', value: '192.168.1.24', detail: '网关 192.168.1.1' },
      { label: 'MAC 地址', value: 'A4:5E:60:••:••:21' },
    ] },
    { title: 'DNS 与代理', icon: 'external', rows: [
      { label: 'DNS 服务器', value: '自动获取', detail: '192.168.1.1' },
      { label: '代理服务器', value: '未配置' },
      { label: '网络状态', value: '互联网连接正常', status: '在线' },
    ] },
  ] },
  远程访问: { description: '设备远程连接概况与访问方式。', cards: [
    { title: '远程访问状态', icon: 'external', rows: [
      { label: '连接服务', value: '未启用', detail: '启用后可从外部网络访问设备' },
      { label: '设备地址', value: '尚未分配' },
    ] },
    { title: '访问方式', icon: 'share', layout: 'list', rows: [
      { label: '安全连接', value: '等待配置', detail: '加密访问设备管理界面' },
      { label: '局域网访问', value: 'http://192.168.1.24:5666', detail: '仅限当前局域网' },
    ] },
    { title: '连接建议', icon: 'check', rows: [
      { label: '网络环境', value: '先确认路由器与防火墙允许所需连接。' },
      { label: '账户保护', value: '建议为管理员账户设置强密码并启用双重验证。' },
    ] },
  ] },
  SSH: { description: '查看安全外壳服务状态与连接参数。', cards: [
    { title: 'SSH 服务', icon: 'external', rows: [
      { label: '服务状态', value: '未启用', detail: '当前设备未开放 SSH 连接' },
      { label: '监听端口', value: '22' },
      { label: '允许账户', value: '管理员账户' },
    ] },
    { title: '认证方式', icon: 'check', rows: [
      { label: '密码认证', value: '未配置' },
      { label: '密钥认证', value: '未配置', detail: '添加公钥以使用密钥登录' },
      { label: '最近连接', value: '暂无记录' },
    ] },
  ] },
  安全性: { description: '仅作布局示例，未执行设备安全检查。', cards: [
    { title: '安全概况', icon: 'check', layout: 'metrics', rows: [
      { label: '系统状态', value: '未检测' }, { label: '账户保护', value: '未知' }, { label: '安全事件', value: '未知' },
    ] },
    { title: '访问保护', icon: 'user', rows: [
      { label: '登录失败保护', value: '未接入' }, { label: '双重验证', value: '未接入' },
    ] },
  ] },
  文件共享协议: { description: '查看文件共享服务及协议状态。', cards: [
    { title: 'SMB 文件服务', icon: 'share', rows: [
      { label: '协议状态', value: '未提供', detail: '适用于 Windows 与多数桌面系统' },
      { label: '工作组', value: 'WORKGROUP' },
      { label: '最大协议版本', value: 'SMB 3' },
    ] },
    { title: 'NFS 文件服务', icon: 'share', rows: [
      { label: '协议状态', value: '未启用', detail: '适用于 Linux 与 Unix 系统' },
      { label: '允许主机', value: '未设置' },
    ] },
  ] },
  许可证: { description: '设备版本许可与可用功能。', cards: [
    { title: '当前版本', icon: 'check', rows: [
      { label: '版本名称', value: 'uNAS Community' },
      { label: '许可证状态', value: '未接入' },
      { label: '授权设备', value: '1 台设备' },
    ] },
    { title: '授权功能', icon: 'app', layout: 'list', rows: [
      { label: '基础系统功能', value: '已包含' },
      { label: '应用中心', value: '已包含' },
      { label: '系统更新', value: '已包含' },
    ] },
  ] },
  通知设置: { description: '通知类别与接收方式概览。', cards: [
    { title: '系统通知', icon: 'activity', layout: 'list', rows: [
      { label: '系统更新', value: '桌面通知', detail: '有更新时提醒' },
      { label: '存储空间', value: '桌面通知', detail: '空间不足时提醒' },
      { label: '安全事件', value: '桌面通知', detail: '检测到登录异常时提醒' },
    ] },
    { title: '通知时段', icon: 'clock', rows: [
      { label: '免打扰', value: '未设置' },
      { label: '通知历史', value: '保留最近 30 天' },
    ] },
  ] },
  硬件和电源: { description: '设备硬件规格与电源运行状态。', cards: [
    { title: '处理器与内存', icon: 'gear', layout: 'list', rows: [
      { label: '处理器', value: '8 核桌面处理器', detail: '16 线程' },
      { label: '运行内存', value: '16 GB', detail: '当前使用 7 GB' },
      { label: '图形设备', value: '集成图形' },
    ] },
    { title: '电源状态', icon: 'activity', rows: [
      { label: '运行模式', value: '平衡' },
      { label: '休眠策略', value: '设备空闲时保持运行' },
      { label: '开机时间', value: '今天 09:12' },
    ] },
    { title: '散热状态', icon: 'activity', layout: 'metrics', rows: [
      { label: '处理器温度', value: '42 °C' }, { label: '系统温度', value: '36 °C' }, { label: '风扇状态', value: '正常' },
    ] },
  ] },
}

function SettingsCard({ title, icon, children, className = '' }: {
  title: string; icon: Parameters<typeof LineIcon>[0]['name']; children: ReactNode; className?: string
}) {
  return <section className={`system-settings-card ${className}`}>
    <h2><LineIcon name={icon} />{title}</h2>
    {children}
  </section>
}

function DetailPage({ title, page, live }: { title: string; page: SettingPageData; live: boolean }) {
  return <>
    <header className="system-settings-heading">
      <div><span>系统设置</span><h1>{title}</h1><p>{page.description}</p></div>
      <div className="system-settings-heading-badges"><span className="system-settings-preview-badge">{live ? '只读' : '示例数据 · 未连接设备'}</span><span className="system-settings-page-count">{page.cards.length} 个设置分组</span></div>
    </header>
    <div className="system-settings-grid system-settings-grid--detail">
      {page.cards.map(card => <SettingsCard key={card.title} title={card.title} icon={card.icon} className="system-settings-detail-card">
        <div className={`system-settings-rows system-settings-rows--${card.layout ?? 'plain'}`}>
          {card.rows.map(row => <div className="system-settings-row" key={JSON.stringify([row.label, row.detail])}>
            <div className="system-settings-row-copy"><strong>{row.label}</strong>{row.detail && <span>{row.detail}</span>}</div>
            <span className="system-settings-row-value">{row.value}</span>
            {row.status && <span className="system-settings-row-status">{row.status}</span>}
          </div>)}
        </div>
      </SettingsCard>)}
    </div>
  </>
}

export default function SystemSettings() {
  const [selected, setSelected] = useState('设备信息')
  const { snapshot } = useInstalledApps()
  const [version, setVersion] = useState('读取中…')
  useEffect(() => { void system.version().then(setVersion, () => setVersion('未知')) }, [])
  const livePages: Record<string, SettingPageData> = {
    更新和还原: { description: '当前安装的扩展版本。', cards: [
      { title: '扩展信息', icon: 'refresh', rows: [
        { label: 'WebOS', value: version }, { label: 'Kernel API', value: String(system.apiVersion) },
      ] },
    ] },
    应用: { description: '签名应用的本地安装状态，管理操作请前往应用中心。', cards: [
      { title: '已安装应用', icon: 'app', rows: snapshot?.apps.length
        ? snapshot.apps.map(({ entry, enabled }) => ({ label: entry.title, detail: entry.id, value: entry.version,
          status: snapshot.revoked.includes(entry.manifestSha256) ? '已撤销' : enabled ? '已启用' : '已停用' }))
        : [{ label: '应用数量', value: snapshot ? '0' : '读取中…' }] },
    ] },
  }
  return <div className="system-settings">
    <aside className="system-settings-sidebar" aria-label="系统设置分类">
      <nav>
        {navigation.map(([label, icon]) => <button key={label} type="button" className="system-settings-nav-item"
          aria-current={selected === label ? 'page' : undefined} onClick={() => setSelected(label)}>
          <LineIcon name={icon} /><span>{label}</span>
        </button>)}
      </nav>
    </aside>
    <main className="system-settings-content" key={selected}>
      {selected === '内核状态' ? <KernelControls /> :
        selected !== '设备信息' ? <DetailPage title={selected} page={livePages[selected] ?? detailPages[selected]} live={!!livePages[selected]} /> : <>
      <header className="system-settings-heading">
        <div><span>系统概览</span><h1>设备信息</h1></div>
        <span className="system-settings-preview-badge">设备数据为示例</span>
      </header>
      <div className="system-settings-grid">
        <SettingsCard title="设备名称" icon="app" className="system-settings-device">
          <div className="system-settings-device-row"><div><strong>uNAS 工作站</strong><span>设备 ID　 WOS-8A21-4F60</span></div><span className="system-settings-device-glyph"><LineIcon name="app" /></span></div>
          <div className="system-settings-tags"><span>本地设备</span><span>已连接</span></div>
        </SettingsCard>
        <SettingsCard title="系统版本" icon="refresh" className="system-settings-version">
          <div className="system-settings-version-line"><strong>uNAS <b>{version}</b></strong><span>已安装的扩展</span></div>
        </SettingsCard>

        <SettingsCard title="系统安装空间" icon="package">
          <div className="system-settings-storage-row"><div className="system-settings-ring"><strong>24%</strong></div><div className="system-settings-storage-meta"><span><i />已用</span><strong>15.4 <small>GB</small></strong><span><i className="muted" />总容量</span><strong>64 <small>GB</small></strong><p>系统盘　SSD</p></div></div>
        </SettingsCard>
        <SettingsCard title="存储空间" icon="folder">
          <div className="system-settings-storage-row"><div className="system-settings-ring system-settings-ring--empty"><strong>12%</strong></div><div className="system-settings-storage-meta"><span><i />已用</span><strong>120 <small>GB</small></strong><span><i className="muted" />总容量</span><strong>1 <small>TB</small></strong><p>数据卷　HDD 1</p></div></div>
        </SettingsCard>

        <SettingsCard title="硬件信息" icon="gear">
          <dl className="system-settings-hardware"><div><dt>处理器</dt><dd>8 核桌面处理器 <span>·</span> 16 线程</dd></div><div><dt>运行内存</dt><dd>16 GB</dd></div><div><dt>图形设备</dt><dd>集成图形</dd></div></dl>
        </SettingsCard>
        <SettingsCard title="网络" icon="share">
          <div className="system-settings-network-tabs"><span>有线网络</span><span>无线网络</span></div>
          <dl className="system-settings-network"><div><dt>连接状态</dt><dd><i />已连接</dd></div><div><dt>网络接口</dt><dd>Ethernet 1</dd></div><div><dt>IPv4 地址</dt><dd>192.168.1.24</dd></div></dl>
        </SettingsCard>

        <SettingsCard title="账户" icon="user" className="system-settings-small-card">
          <strong className="system-settings-card-value">本地管理员</strong><span className="system-settings-card-note">管理设备用户与访问权限</span>
        </SettingsCard>
        <SettingsCard title="远程访问" icon="external" className="system-settings-small-card">
          <strong className="system-settings-card-value">未启用</strong><span className="system-settings-card-note">远程连接当前处于关闭状态</span>
        </SettingsCard>
      </div>
      </>}
    </main>
  </div>
}
