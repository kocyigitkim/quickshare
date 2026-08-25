import { useEffect, useState } from 'react'
import type { AppLanguage, PeerSession } from '../shared/types'
import { resolveLanguage, t as translate, type Lang } from './i18n'

export default function TrayPanel() {
  const [sessions, setSessions] = useState<PeerSession[]>([])
  const [lang, setLang] = useState<Lang>('en')

  useEffect(() => {
    window.quickshare.listSessions().then(setSessions)
    return window.quickshare.onSessionsChanged(setSessions)
  }, [])

  useEffect(() => {
    // The tray panel is a singleton window kept alive across shows (not
    // recreated), so refetch settings whenever it regains focus to pick up
    // a language change made in the main window's session.
    const refetch = () => {
      window.quickshare
        .getSettings()
        .then((s: { language: AppLanguage }) => setLang(resolveLanguage(s.language)))
        .catch(() => {})
    }
    refetch()
    window.addEventListener('focus', refetch)
    return () => window.removeEventListener('focus', refetch)
  }, [])

  const t = (key: string, ...args: (string | number)[]) => translate(lang, key, ...args)

  return (
    <div className="tray-panel">
      <h2 className="gradient-text">QuickShare</h2>
      {sessions.length === 0 && <div className="empty-state">{t('tray.empty')}</div>}
      {sessions.map((s) => (
        <div className="session-row glass glass--small" key={s.peerId}>
          <div className="top">
            <span>{s.peerName || '…'}</span>
            <span className={s.state === 'incomingRequest' ? 'state-waiting' : undefined}>
              {s.state === 'incomingRequest' && <span className="dot amber" />}
              {t(`trayState.${s.state}`)}
            </span>
          </div>
          {s.progress && (
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{ width: `${Math.min(100, (s.progress.bytesTransferred / Math.max(s.progress.totalBytes, 1)) * 100)}%` }}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
