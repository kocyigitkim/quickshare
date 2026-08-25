import { useEffect, useMemo, useRef, useState } from 'react'
import { ConflictPolicy, type AppLanguage, type DiscoveredDevice, type InstalledApp, type PeerSession, type ReceiveSettings, type TrustedPeer } from '../shared/types'
import TitleBar from './TitleBar'
import TransferView from './TransferView'
import { AppTile, FileTypeTile, Icon, deviceIcon } from './ui'
import { I18nProvider, resolveLanguage, t as translate } from './i18n'

type Filter = 'trusted' | 'new' | 'all'

interface UnifiedDevice {
  identityId: string
  name: string
  online: boolean
  trusted: boolean
  meta: string
}

const FILTER_KEYS: Record<Filter, string> = { trusted: 'devices.filter.trusted', new: 'devices.filter.new', all: 'devices.filter.all' }

export default function App() {
  const [selectedPaths, setSelectedPaths] = useState<string[]>([])
  const [devices, setDevices] = useState<DiscoveredDevice[]>([])
  const [trustedPeers, setTrustedPeers] = useState<TrustedPeer[]>([])
  const [sessions, setSessions] = useState<PeerSession[]>([])
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  // Applications picker (macOS): lazily fetched when the card is first expanded.
  const [installedApps, setInstalledApps] = useState<InstalledApp[] | null>(null)
  const [appsOpen, setAppsOpen] = useState(false)
  const [selectedApps, setSelectedApps] = useState<Map<string, boolean>>(new Map()) // .app bundle path -> includeData
  // Receive settings panel (inline, toggled from the header gear).
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [receiveSettings, setReceiveSettings] = useState<ReceiveSettings | null>(null)
  // Screen routing (presentation only — driven by the same session state machine):
  const [pendingPeerId, setPendingPeerId] = useState<string | null>(null) // transfer we just started (connecting)
  const [minimizedIds, setMinimizedIds] = useState<Set<string>>(new Set()) // active sessions the user backed out of
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set()) // finished sessions whose summary was closed
  const transferSeenRef = useRef(new Set<string>()) // peers observed sending/receiving in this renderer

  const lang = resolveLanguage(receiveSettings?.language ?? 'system')
  const t = (key: string, ...args: (string | number)[]) => translate(lang, key, ...args)

  useEffect(() => {
    // Fetched eagerly (not just when the settings panel opens) so the whole
    // renderer can resolve its language on first paint.
    window.quickshare.getSettings().then(setReceiveSettings).catch(() => {})
  }, [])

  useEffect(() => {
    const noteSessions = (list: PeerSession[]) => {
      for (const s of list) {
        if (s.state === 'sending' || s.state === 'receiving') transferSeenRef.current.add(s.peerId)
      }
      // A minimized session that finished should pop its summary back open.
      setMinimizedIds((prev) => {
        const next = new Set(
          [...prev].filter((id) => {
            const s = list.find((x) => x.peerId === id)
            return s && s.state !== 'closed' && s.state !== 'failed'
          }),
        )
        return next.size === prev.size ? prev : next
      })
      setSessions(list)
    }
    window.quickshare.listTrustedPeers().then(setTrustedPeers)
    window.quickshare.listSessions().then(noteSessions)
    const offDevices = window.quickshare.onDevicesChanged(setDevices)
    const offSessions = window.quickshare.onSessionsChanged((next) => {
      noteSessions(next)
      window.quickshare.listTrustedPeers().then(setTrustedPeers)
    })
    const offError = window.quickshare.onError((_peerId, message) => setError(message))
    return () => {
      offDevices()
      offSessions()
      offError()
    }
  }, [])

  const deviceRows = useMemo<UnifiedDevice[]>(() => {
    const trusted = trustedPeers.map((p) => ({
      identityId: p.id,
      name: p.name,
      online: devices.some((d) => d.identityId === p.id),
      trusted: true,
      meta: p.lastKnownHost,
    }))
    const untrusted = devices
      .filter((d) => !trustedPeers.some((p) => p.id === d.identityId))
      .map((d) => ({ identityId: d.identityId, name: d.name, online: true, trusted: false, meta: d.host }))
    if (filter === 'trusted') return trusted
    if (filter === 'new') return untrusted
    return [...trusted, ...untrusted]
  }, [devices, trustedPeers, filter])

  const trustedCount = deviceRows.filter((d) => d.trusted).length

  // Which session (if any) takes over the window, mirroring the mobile navigation flow.
  const activeSession = useMemo<PeerSession | null>(() => {
    const open = (s: PeerSession) => !minimizedIds.has(s.peerId)
    return (
      sessions.find((s) => (s.state === 'awaitingConfirmation' || s.state === 'incomingRequest') && open(s)) ??
      sessions.find((s) => (s.state === 'sending' || s.state === 'receiving') && open(s)) ??
      (pendingPeerId ? sessions.find((s) => s.peerId === pendingPeerId && (s.state === 'connecting' || s.state === 'idle')) : undefined) ??
      sessions.find((s) => (s.state === 'closed' || s.state === 'failed') && transferSeenRef.current.has(s.peerId) && !dismissedIds.has(s.peerId)) ??
      null
    )
  }, [sessions, minimizedIds, dismissedIds, pendingPeerId])

  const minimizedSessions = sessions.filter((s) => minimizedIds.has(s.peerId) && s.state !== 'closed' && s.state !== 'failed')

  function closeSession(s: PeerSession) {
    if (s.state === 'closed' || s.state === 'failed') setDismissedIds((prev) => new Set(prev).add(s.peerId))
    else setMinimizedIds((prev) => new Set(prev).add(s.peerId))
    if (pendingPeerId === s.peerId) setPendingPeerId(null)
  }

  function reopenSession(peerId: string) {
    setMinimizedIds((prev) => {
      const next = new Set(prev)
      next.delete(peerId)
      return next
    })
  }

  async function addFiles() {
    const picked = await window.quickshare.pickFiles()
    setSelectedPaths((prev) => [...new Set([...prev, ...picked])])
  }

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragActive(false)
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.quickshare.getPathForFile(f))
      .filter((p): p is string => !!p)
    setSelectedPaths((prev) => [...new Set([...prev, ...paths])])
  }

  function removePath(path: string) {
    setSelectedPaths((prev) => prev.filter((p) => p !== path))
  }

  function toggleApp(path: string) {
    setSelectedApps((prev) => {
      const next = new Map(prev)
      if (next.has(path)) next.delete(path)
      else next.set(path, true) // default: include the app's data
      return next
    })
  }

  function setAppIncludeData(path: string, includeData: boolean) {
    setSelectedApps((prev) => {
      if (!prev.has(path)) return prev
      const next = new Map(prev)
      next.set(path, includeData)
      return next
    })
  }

  function toggleAllApps() {
    setSelectedApps((prev) => {
      if (!installedApps) return prev
      if (prev.size === installedApps.length) return new Map()
      return new Map(installedApps.map((a) => [a.path, prev.get(a.path) ?? true]))
    })
  }

  async function toggleAppsCard() {
    const next = !appsOpen
    setAppsOpen(next)
    if (next && installedApps === null) {
      try {
        setInstalledApps(await window.quickshare.listApplications())
      } catch {
        setInstalledApps([]) // empty → card hides itself
      }
    }
  }

  async function toggleSettingsPanel() {
    const next = !settingsOpen
    setSettingsOpen(next)
    if (next && receiveSettings === null) {
      try {
        setReceiveSettings(await window.quickshare.getSettings())
      } catch {
        /* panel falls back to defaults until the backend answers */
      }
    }
  }

  async function toggleAutoAccept() {
    const cur = receiveSettings ?? { autoAccept: false, defaultReceiveDir: null, language: 'system' as const }
    setReceiveSettings({ ...cur, autoAccept: !cur.autoAccept }) // optimistic
    try {
      setReceiveSettings(await window.quickshare.setSettings({ autoAccept: !cur.autoAccept }))
    } catch {
      setReceiveSettings(cur)
    }
  }

  async function changeDefaultDir() {
    try {
      const dir = await window.quickshare.chooseDirectory()
      if (!dir) return
      setReceiveSettings(await window.quickshare.setSettings({ defaultReceiveDir: dir }))
    } catch (err) {
      setError(String(err))
    }
  }

  async function resetDefaultDir() {
    const cur = receiveSettings
    if (cur) setReceiveSettings({ ...cur, defaultReceiveDir: null }) // optimistic
    try {
      setReceiveSettings(await window.quickshare.setSettings({ defaultReceiveDir: null }))
    } catch {
      setReceiveSettings(cur)
    }
  }

  async function setLanguage(language: AppLanguage) {
    const cur = receiveSettings ?? { autoAccept: false, defaultReceiveDir: null, language: 'system' as const }
    setReceiveSettings({ ...cur, language }) // optimistic
    try {
      setReceiveSettings(await window.quickshare.setSettings({ language }))
    } catch {
      setReceiveSettings(cur)
    }
  }

  async function transfer() {
    if (!selectedTargetId || (selectedPaths.length === 0 && selectedApps.size === 0)) return
    setError(null)
    try {
      const { peerId } = await window.quickshare.startTransfer({
        targetIdentityId: selectedTargetId,
        paths: selectedPaths,
        apps: selectedApps.size > 0 ? [...selectedApps].map(([path, includeData]) => ({ path, includeData })) : undefined,
        conflictPolicy: ConflictPolicy.replace,
      })
      setPendingPeerId(peerId)
      setSelectedPaths([])
      setSelectedApps(new Map())
      setSelectedTargetId(null)
    } catch (err) {
      setError(String(err))
    }
  }

  const canTransfer = !!selectedTargetId && (selectedPaths.length > 0 || selectedApps.size > 0)

  if (activeSession) {
    return (
      <div className="app">
        <TitleBar />
        <div className="app-body">
          <I18nProvider lang={lang}>
            <TransferView key={activeSession.peerId} session={activeSession} onClose={() => closeSession(activeSession)} />
          </I18nProvider>
        </div>
      </div>
    )
  }

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <header className="main-header">
          <div>
            <h1 className="page-title">QuickShare</h1>
            <p className="dim">{t('main.subtitle')}</p>
          </div>
          <div className="header-actions">
            <button className="icon-btn glass" onClick={toggleSettingsPanel} aria-label={t('header.settingsAriaLabel')} aria-expanded={settingsOpen}>
              <Icon name="gear" size={19} />
            </button>
            <span className="avatar glass">
              <Icon name="person" size={19} />
              <span className="avatar-dot" />
            </span>
          </div>
        </header>

        {settingsOpen && (
          <section className="glass glass--tint settings-panel">
            <h2 className="card-title">{t('settings.title')}</h2>
            <div className="settings-row">
              <div className="settings-info">
                <span className="settings-label">{t('settings.autoAccept.label')}</span>
              </div>
              <button
                className={`toggle${(receiveSettings?.autoAccept ?? false) ? ' on' : ''}`}
                role="switch"
                aria-checked={receiveSettings?.autoAccept ?? false}
                aria-label={t('settings.autoAccept.label')}
                onClick={toggleAutoAccept}
              >
                <span className="toggle-knob" />
              </button>
            </div>
            <div className="settings-row">
              <div className="settings-info">
                <span className="settings-label">{t('settings.defaultDir.label')}</span>
                <span className="settings-value" title={receiveSettings?.defaultReceiveDir ?? undefined}>
                  {receiveSettings?.defaultReceiveDir ?? t('settings.defaultDir.default')}
                </span>
              </div>
              {receiveSettings?.defaultReceiveDir && (
                <button className="text-btn" onClick={resetDefaultDir}>
                  {t('settings.reset')}
                </button>
              )}
              <button className="btn-mini glass" onClick={changeDefaultDir}>
                {t('settings.change')}
              </button>
            </div>
            <div className="settings-row">
              <div className="settings-info">
                <span className="settings-label">{t('settings.language.label')}</span>
              </div>
              <div className="seg glass">
                <button className={`seg-item${(receiveSettings?.language ?? 'system') === 'system' ? ' active' : ''}`} onClick={() => setLanguage('system')}>
                  {t('settings.language.system')}
                </button>
                <button className={`seg-item${receiveSettings?.language === 'tr' ? ' active' : ''}`} onClick={() => setLanguage('tr')}>
                  {t('settings.language.tr')}
                </button>
                <button className={`seg-item${receiveSettings?.language === 'en' ? ' active' : ''}`} onClick={() => setLanguage('en')}>
                  {t('settings.language.en')}
                </button>
              </div>
            </div>
          </section>
        )}

        {error && <div className="error-banner">{error}</div>}

        <div className="main-grid">
          <div className="send-col">
          <section className="glass glass--tint glass--glow files-card">
            <div
              className={`drop-zone${dragActive ? ' drag-active' : ''}`}
              onClick={addFiles}
              onDragOver={(e) => {
                e.preventDefault()
                setDragActive(true)
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
            >
              <Icon name="cloudUpload" size={38} className="drop-icon" />
              <div className="drop-title">{t('dropzone.title')}</div>
              <div className="dim">{t('dropzone.subtitle')}</div>
            </div>

            {selectedPaths.length > 0 && (
              <div className="chip-row">
                {selectedPaths.map((p) => {
                  const name = p.split('/').pop() ?? p
                  return (
                    <div className="chip" key={p} title={p}>
                      <FileTypeTile name={name} size={30} />
                      <span className="chip-name">{name}</span>
                      <button className="chip-remove" onClick={() => removePath(p)} aria-label={t('chip.removeAriaLabel')}>
                        <Icon name="close" size={12} strokeWidth={1.8} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
            {(selectedPaths.length > 0 || selectedApps.size > 0) && (
              <div className="total-line">
                {t('total.label')}{' '}
                <b>{selectedApps.size > 0 ? t('total.filesAndApps', selectedPaths.length, selectedApps.size) : t('total.items', selectedPaths.length)}</b>
              </div>
            )}
          </section>

          {!(installedApps !== null && installedApps.length === 0) && (
            <section className="glass apps-card">
              <button className="apps-head" onClick={toggleAppsCard} aria-expanded={appsOpen}>
                <span className="apps-head-icon">
                  <Icon name="appGrid" size={19} />
                </span>
                <span className="apps-title">{t('apps.title')}</span>
                <Icon name="chevronDown" size={16} className={`apps-chevron${appsOpen ? ' open' : ''}`} />
              </button>
              {appsOpen &&
                (installedApps === null ? (
                  <div className="empty-state">{t('apps.loading')}</div>
                ) : (
                  <div className="app-table">
                    <div className="app-table-head">
                      <span className={`selector${selectedApps.size > 0 && selectedApps.size === installedApps.length ? ' on' : ''}`} onClick={toggleAllApps}>
                        {selectedApps.size > 0 && (
                          <Icon name="checkmark" size={13} strokeWidth={2.5} />
                        )}
                      </span>
                      <span className="app-table-col-name">{t('apps.table.name')}</span>
                      <span className="app-table-col-data">{t('apps.table.data')}</span>
                    </div>
                    <div className="app-table-body">
                      {installedApps.map((a) => {
                        const includeData = selectedApps.get(a.path)
                        const on = includeData !== undefined
                        return (
                          <div key={a.path} className={`app-table-row${on ? ' on' : ''}`}>
                            <span className={`selector${on ? ' on' : ''}`} onClick={() => toggleApp(a.path)}>
                              {on && <Icon name="checkmark" size={13} strokeWidth={2.5} />}
                            </span>
                            <span className="app-table-col-name" onClick={() => toggleApp(a.path)}>
                              <AppTile size={26} />
                              <span className="app-name">{a.name}</span>
                            </span>
                            <span className="app-table-col-data">
                              <button
                                className={`toggle toggle--small${on && includeData ? ' on' : ''}${on ? '' : ' disabled'}`}
                                role="switch"
                                aria-checked={on && includeData}
                                aria-label={t('apps.row.transferAriaLabel', a.name)}
                                disabled={!on}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  if (on) setAppIncludeData(a.path, !includeData)
                                }}
                              >
                                <span className="toggle-knob" />
                              </button>
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
            </section>
          )}
          </div>

          <section className="devices-col">
            <div className="devices-head">
              <h2 className="section-title">{t('devices.title')}</h2>
              <div className="seg glass">
                {(Object.keys(FILTER_KEYS) as Filter[]).map((k) => (
                  <button key={k} className={`seg-item${filter === k ? ' active' : ''}`} onClick={() => setFilter(k)}>
                    {t(FILTER_KEYS[k])}
                  </button>
                ))}
              </div>
            </div>

            <div className="device-list">
              {deviceRows.length === 0 && <div className="empty-state">{t('devices.empty')}</div>}
              {deviceRows.map((d, i) => {
                const selected = selectedTargetId === d.identityId
                return (
                  <div key={d.identityId}>
                    {filter === 'all' && trustedCount > 0 && i === trustedCount && (
                      <div className="divider">
                        <span className="divider-line" />
                        <span className="divider-text">{t('devices.divider.new')}</span>
                        <span className="divider-line" />
                      </div>
                    )}
                    <div
                      className={`glass device-row${selected ? ' glass--tint glass--glow selected' : ''}`}
                      onClick={() => setSelectedTargetId(d.identityId)}
                    >
                      <span className={`device-icon${d.trusted ? '' : ' violet'}`}>
                        <Icon name={deviceIcon(d.name)} size={20} />
                      </span>
                      <span className="device-info">
                        <span className="device-name">{d.name}</span>
                        <span className="device-status">
                          <span className={`dot${d.trusted ? (d.online ? ' online' : '') : ' new'}`} />
                          {d.trusted ? (d.online ? t('devices.status.online') : t('devices.status.offline')) : t('devices.status.newFound')}
                        </span>
                        <span className="device-meta">{d.meta}</span>
                      </span>
                      <span className={`badge${d.trusted ? ' badge-trusted' : ' badge-new'}`}>{d.trusted ? t('devices.badge.paired') : t('devices.badge.new')}</span>
                      <span className={`selector${selected ? ' on' : ''}`}>{selected && <Icon name="checkmark" size={13} strokeWidth={2.5} />}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        </div>

        {minimizedSessions.length > 0 && (
          <section className="ongoing">
            <h2 className="section-title">{t('ongoing.title')}</h2>
            {minimizedSessions.map((s) => (
              <div className="glass glass--small ongoing-row" key={s.peerId} onClick={() => reopenSession(s.peerId)}>
                <Icon name={s.direction === 'send' ? 'paperPlane' : 'download'} size={15} className="ongoing-icon" />
                <span className="ongoing-name">{s.peerName || '…'}</span>
                <span className="ongoing-state">{t(`state.${s.state}`)}</span>
                {s.progress && (
                  <span className="bar mini">
                    <span
                      className="bar-fill"
                      style={{ width: `${Math.min(100, (s.progress.bytesTransferred / Math.max(s.progress.totalBytes, 1)) * 100)}%` }}
                    />
                  </span>
                )}
                <Icon name="chevronForward" size={14} className="dim-icon" />
              </div>
            ))}
          </section>
        )}
      </div>

      <footer className="bottom-bar">
        <button className="btn btn-primary btn-block" disabled={!canTransfer} onClick={transfer}>
          <Icon name="paperPlane" size={17} />
          {t('footer.transfer')}
        </button>
      </footer>
    </div>
  )
}
