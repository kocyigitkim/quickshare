import { useEffect, useRef, useState } from 'react'
import type { PeerSession, TransferRequestSummary } from '../shared/types'
import { useI18n } from './i18n'
import { AppTile, ChannelBar, CircularProgress, FileTypeTile, Icon, StatCard, deviceIcon } from './ui'

function formatBytes(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)} GB`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)} KB`
  return `${n} B`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—:—'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

function middleTruncate(s: string, max: number): string {
  if (s.length <= max) return s
  const head = Math.ceil((max - 1) / 2)
  const tail = max - 1 - head
  return `${s.slice(0, head)}…${s.slice(s.length - tail)}`
}

/** Compact 'Kaydedilecek yer' row: shows the local override, else the saved
 *  default dir (best-effort fetch), else the built-in Downloads/QuickShare label. */
function DestinationRow({ dir, onChange }: { dir: string | null; onChange: (dir: string) => void }) {
  const { t } = useI18n()
  const [fallback, setFallback] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    // Guarded: the running app's preload may predate getSettings while the backend lands.
    if (typeof window.quickshare.getSettings === 'function') {
      window.quickshare
        .getSettings()
        .then((s) => {
          if (alive && s) setFallback(s.defaultReceiveDir)
        })
        .catch(() => {})
    }
    return () => {
      alive = false
    }
  }, [])
  const value = dir ?? fallback
  async function choose() {
    const picked = await window.quickshare.chooseDirectory()
    if (picked) onChange(picked)
  }
  return (
    <div className="dest-row">
      <span className="dest-icon">
        <Icon name="folder" size={18} />
      </span>
      <span className="dest-info">
        <span className="dest-label">{t('dest.label')}</span>
        <span className="dest-value" title={value ?? undefined}>
          {value ? middleTruncate(value, 42) : t('settings.defaultDir.default')}
        </span>
      </span>
      <button className="btn-mini glass" onClick={choose}>
        {t('settings.change')}
      </button>
    </div>
  )
}

/** One-line items/names summary of an incoming TransferRequestSummary. */
function RequestLine({ request, withNames = false }: { request: TransferRequestSummary; withNames?: boolean }) {
  const { t } = useI18n()
  const names = request.names.join(', ')
  const text =
    request.kind === 'apps'
      ? t('request.apps', names)
      : withNames && names
        ? t('request.itemsWithNames', request.items, names)
        : t('total.items', request.items)
  return (
    <div className="request-line">
      {request.kind === 'apps' && <Icon name="appGrid" size={15} />}
      <span>{text}</span>
    </div>
  )
}

/** Incoming transfer request screen: trusted sender wants to send, pick a destination and accept/reject. */
function IncomingRequestView({ session, onClose }: { session: PeerSession; onClose: () => void }) {
  const { t } = useI18n()
  const [destDir, setDestDir] = useState<string | null>(null)
  const req = session.request
  const isApps = req?.kind === 'apps'
  return (
    <div className="screen">
      <div className="screen-header">
        <button className="icon-btn glass" onClick={onClose} aria-label={t('common.back')}>
          <Icon name="chevronBack" size={19} />
        </button>
        <h1 className="screen-title">{t('incoming.title')}</h1>
      </div>

      <div className="glass glass--strong glass--tint glass--glow incoming-card">
        <div className="peer-row">
          <Icon name={deviceIcon(session.peerName || '')} size={18} className="peer-row-icon" />
          <span className="peer-row-name">{session.peerName || '…'}</span>
          <span className="role-badge">{t('incoming.trustedBadge')}</span>
          <span className="dot online" />
        </div>

        {req && (
          <div className="request-block">
            <RequestLine request={req} />
            {req.names.length > 0 && (
              <div className="request-chips">
                {req.names.map((n) => (
                  <span className="req-chip" key={n} title={n}>
                    {isApps ? <AppTile size={26} /> : <FileTypeTile name={n} size={26} />}
                    <span className="req-chip-name">{n}</span>
                  </span>
                ))}
              </div>
            )}
            {isApps && (
              <div className="request-note">
                <Icon name="download" size={16} />
                <span>{t('incoming.appsNote')}</span>
              </div>
            )}
          </div>
        )}

        <DestinationRow dir={destDir} onChange={setDestDir} />
      </div>

      <div className="button-row">
        <button
          className="btn btn-secondary"
          style={{ flex: 0.42 }}
          onClick={() => window.quickshare.respondToIncoming(session.peerId, { accept: false })}
        >
          {t('incoming.reject')}
        </button>
        <button
          className="btn btn-primary"
          style={{ flex: 0.58 }}
          onClick={() => window.quickshare.respondToIncoming(session.peerId, { accept: true, destDir: destDir ?? undefined })}
        >
          {t('incoming.accept')}
        </button>
      </div>
    </div>
  )
}

/** Pairing confirmation screen (design_03): shield, big gradient code, device roles. */
function PairingView({ session, onClose }: { session: PeerSession; onClose: () => void }) {
  const { t } = useI18n()
  const isSender = session.direction === 'send'
  const code = session.pairingCode
  const [destDir, setDestDir] = useState<string | null>(null)
  return (
    <div className="screen">
      <div className="screen-header">
        <button className="icon-btn glass" onClick={onClose} aria-label={t('common.back')}>
          <Icon name="chevronBack" size={19} />
        </button>
        <h1 className="screen-title">{t('pairing.title')}</h1>
      </div>

      <div className="glass glass--strong glass--tint glass--glow pairing-card">
        <div className="shield-wrap">
          <span className="shield-ring" />
          <span className="shield-holder">
            <Icon name="shield" size={36} />
            <Icon name="lock" size={13} className="lock-overlay" strokeWidth={1.8} />
          </span>
        </div>

        <h2 className="pairing-question">
          {t('pairing.question.line1')}
          <br />
          {t('pairing.question.line2')}
        </h2>
        <p className="dim center">
          {t('pairing.subtitle.line1')}
          <br />
          {t('pairing.subtitle.line2')}
        </p>

        <div className="pairing-code gradient-text">{code ? `${code.slice(0, 3)}  ${code.slice(3)}` : '——  ——'}</div>

        <div className="peer-row">
          <Icon name="laptop" size={18} className="peer-row-icon" />
          <span className="peer-row-name">{t('pairing.thisDevice')}</span>
          <span className="role-badge">{isSender ? t('pairing.role.sender') : t('pairing.role.receiver')}</span>
          <span className="dot online" />
        </div>
        <Icon name="ellipsisVertical" size={15} className="peer-ellipsis" />
        <div className="peer-row">
          <Icon name={deviceIcon(session.peerName || '')} size={18} className="peer-row-icon" />
          <span className="peer-row-name">{session.peerName || '…'}</span>
          <span className="role-badge">{isSender ? t('pairing.role.receiver') : t('pairing.role.sender')}</span>
          <span className="dot online" />
        </div>

        {session.request && <RequestLine request={session.request} withNames />}

        {!isSender && <DestinationRow dir={destDir} onChange={setDestDir} />}

        <div className="security-note">
          <Icon name="shield" size={15} />
          <span>{t('pairing.securityNote')}</span>
        </div>
      </div>

      <div className="button-row">
        <button className="btn btn-secondary" style={{ flex: 0.42 }} disabled={!code} onClick={() => window.quickshare.rejectPairing(session.peerId)}>
          {t('incoming.reject')}
        </button>
        <button
          className="btn btn-primary"
          style={{ flex: 0.58 }}
          disabled={!code}
          onClick={() => window.quickshare.confirmPairing(session.peerId, destDir ?? undefined)}
        >
          {t('pairing.confirm')}
        </button>
      </div>
    </div>
  )
}

/** Active transfer screen (design_04): glowing ring, stat tiles, parallel channel bars, SHA row. */
function ProgressView({ session, onClose }: { session: PeerSession; onClose: () => void }) {
  const { t } = useI18n()
  const p = session.progress
  const percent = p ? Math.min(100, (p.bytesTransferred / Math.max(p.totalBytes, 1)) * 100) : 0
  const remaining = p && p.bytesPerSecond > 0 ? (p.totalBytes - p.bytesTransferred) / p.bytesPerSecond : NaN
  const fileName = p?.currentPath?.split('/').pop() ?? '—'
  const channels = p?.channelBytes ?? [0, 0, 0, 0]

  return (
    <div className="screen">
      <div className="screen-header transfer-header">
        <button className="icon-btn glass" onClick={onClose} aria-label={t('common.back')}>
          <Icon name="chevronBack" size={19} />
        </button>
        <div className="screen-heading">
          <h1 className="screen-title big">{t('transfer.title')}</h1>
          <span className="status-chip">
            <span className="dot online pulse" />
            {t('transfer.inProgress')}
          </span>
        </div>
        <span className="avatar glass">
          <Icon name="person" size={18} />
          <span className="avatar-dot" />
        </span>
      </div>

      <div className="glass glass--strong glass--tint glass--glow hero-card">
        <div className="hero-top">
          <CircularProgress percent={percent} />
          <div className="hero-info">
            <div className="percent-label">{t('transfer.percentComplete', Math.round(percent))}</div>
            <div className="file-row">
              <FileTypeTile name={fileName} size={34} />
              <div className="file-meta">
                <div className="file-name">{fileName}</div>
                <div className="dim small">
                  {t('transfer.fileProgress', Math.min((p?.filesTransferred ?? 0) + 1, p?.totalFiles ?? 0), p?.totalFiles ?? 0)}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="bar">
          <div className="bar-fill" style={{ width: `${percent}%` }} />
        </div>

        <div className="stats-grid">
          <StatCard icon="folder" label={t('stat.total')} value={formatBytes(p?.totalBytes ?? 0)} labelFirst />
          <StatCard icon="speedometer" label={t('stat.speed')} value={`${((p?.bytesPerSecond ?? 0) / 1_000_000).toFixed(1)} MB/s`} labelFirst />
          <StatCard icon="clock" label={t('stat.remaining')} value={formatDuration(remaining)} labelFirst />
          <StatCard icon="laptop" label={t('stat.destination')} value={session.peerName || '—'} green labelFirst />
        </div>
      </div>

      <h2 className="section-title">{t('transfer.channelsTitle', channels.length)}</h2>
      <div className="glass channels-card">
        {channels.map((bytes, i) => (
          <ChannelBar
            key={i}
            label={t('transfer.channelLabel', i + 1)}
            percent={(bytes / Math.max((p?.totalBytes ?? 0) / channels.length, 1)) * 100}
          />
        ))}
      </div>

      <div className="glass glass--small sha-row">
        <Icon name="shield" size={18} className="sha-icon" />
        <div className="sha-text">
          <div className="sha-title">{t('transfer.shaTitle')}</div>
          <div className="dim small">{t('transfer.shaSubtitle')}</div>
        </div>
        <Icon name="chevronForward" size={15} className="dim-icon" />
      </div>

      <button className="btn btn-secondary btn-block" onClick={() => window.quickshare.cancelTransfer(session.peerId)}>
        {t('transfer.cancel')}
      </button>
    </div>
  )
}

/** Summary screen (design_05): success orb, stat tiles, checksum banner, sorunlar. */
function SummaryView({ session, durationMs, onClose }: { session: PeerSession; durationMs: number | null; onClose: () => void }) {
  const { t } = useI18n()
  const p = session.progress
  const errors = session.errors
  const ok = session.state === 'closed' && errors.length === 0
  const durationSec = durationMs !== null ? durationMs / 1000 : NaN
  const avgSpeed = Number.isFinite(durationSec) && durationSec > 0 && p ? p.bytesTransferred / durationSec : 0

  return (
    <div className="screen">
      <div className="screen-header summary-header">
        <button className="icon-btn glass" onClick={onClose} aria-label={t('common.back')}>
          <Icon name="chevronBack" size={19} />
        </button>
        <h1 className="screen-title">{t('summary.title')}</h1>
        <span className="avatar glass">
          <Icon name="person" size={18} />
          <span className="avatar-dot" />
        </span>
      </div>

      <div className="glass glass--strong glass--tint glass--glow summary-card">
        <div className="orb-wrap">
          <span className="sparkle s1" />
          <span className="sparkle s2" />
          <span className="sparkle s3" />
          <span className="sparkle s4" />
          <div className={`orb${ok ? '' : ' orb-fail'}`}>
            <Icon name={ok ? 'checkmark' : 'close'} size={42} strokeWidth={2.2} />
          </div>
        </div>
        <h2 className="summary-title">{ok ? t('summary.success') : session.state === 'failed' ? t('summary.failed') : t('summary.partial')}</h2>
        <p className="dim center">{ok ? t('summary.successDesc') : errors.length > 0 ? t('summary.errorsDesc', errors.length) : t('summary.interruptedDesc')}</p>

        <div className="stats-grid">
          <StatCard icon="document" value={String(p?.filesTransferred ?? 0)} label={t('stat.files')} />
          <StatCard icon="server" value={formatBytes(p?.bytesTransferred ?? 0)} label={t('stat.total')} />
          <StatCard icon="clock" value={formatDuration(durationSec)} label={t('stat.duration')} />
          <StatCard icon="speedometer" value={`${(avgSpeed / 1_000_000).toFixed(1)} MB/s`} label={t('stat.avgSpeed')} />
        </div>
      </div>

      <div className={`glass glass--small checksum-banner${ok ? ' ok glass--tint glass--glow' : ' bad'}`}>
        <Icon name={ok ? 'shieldCheck' : 'shield'} size={18} />
        <Icon name={ok ? 'checkmark' : 'close'} size={14} strokeWidth={2} />
        <span>{ok ? t('checksum.ok') : t('checksum.bad')}</span>
      </div>

      <div className="glass problems-card">
        <h3 className="card-title">{t('problems.title')}</h3>
        {errors.length === 0 ? (
          <div className="problems-row">
            <span className="check-circle">
              <Icon name="checkmark" size={18} />
            </span>
            <div>
              <div className="problems-title">{t('problems.none.title')}</div>
              <div className="dim small">{t('problems.none.subtitle')}</div>
            </div>
          </div>
        ) : (
          <ul className="error-list">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
      </div>

      <button className="btn btn-primary btn-block" onClick={onClose}>
        <Icon name="refresh" size={17} />
        {t('summary.newTransfer')}
      </button>
    </div>
  )
}

export default function TransferView({ session, onClose }: { session: PeerSession; onClose: () => void }) {
  // Presentation-only timing: PeerSession carries no duration, so note when this
  // session was first seen transferring and when it finished.
  const startRef = useRef<number | null>(null)
  const endRef = useRef<number | null>(null)
  const active = session.state === 'sending' || session.state === 'receiving'
  const terminal = session.state === 'closed' || session.state === 'failed'
  if (active && startRef.current === null) startRef.current = Date.now()
  if (terminal && startRef.current !== null && endRef.current === null) endRef.current = Date.now()

  if (active) return <ProgressView session={session} onClose={onClose} />
  if (terminal) {
    const durationMs = startRef.current !== null && endRef.current !== null ? endRef.current - startRef.current : null
    return <SummaryView session={session} durationMs={durationMs} onClose={onClose} />
  }
  if (session.state === 'incomingRequest') return <IncomingRequestView session={session} onClose={onClose} />
  return <PairingView session={session} onClose={onClose} />
}
