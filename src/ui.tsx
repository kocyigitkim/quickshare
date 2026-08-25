// Shared liquid-glass UI primitives for the desktop renderer:
// inline SVG icons (Ionicons-like 1.5px outline style) + small visual components
// mirrored from mobile/src/components (FileTypeTile, StatCard, ChannelBar, CircularProgress).

const ICONS = {
  cloudUpload: (
    <>
      <path d="M7 17.5h-.75a4.25 4.25 0 0 1-.4-8.48 5.75 5.75 0 0 1 11.2-1.25A4.5 4.5 0 0 1 17.75 17.5H17" />
      <path d="M12 19v-8.5m0 0-3.25 3.25M12 10.5l3.25 3.25" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="7.75" r="3.25" />
      <path d="M5.75 19.5a6.25 6.25 0 0 1 12.5 0" />
    </>
  ),
  laptop: (
    <>
      <rect x="4.25" y="5.75" width="15.5" height="10" rx="1.5" />
      <path d="M2.75 18.75h18.5" />
    </>
  ),
  desktop: (
    <>
      <rect x="3.25" y="4.75" width="17.5" height="11.5" rx="1.5" />
      <path d="M12 16.25v3M8.75 19.25h6.5" />
    </>
  ),
  phone: (
    <>
      <rect x="7.25" y="2.75" width="9.5" height="18.5" rx="2.5" />
      <path d="M10.75 18.25h2.5" />
    </>
  ),
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  checkmark: <path d="M4.75 12.75l4.75 4.75L19.25 6.5" />,
  chevronBack: <path d="M14.5 5.5L8 12l6.5 6.5" />,
  chevronForward: <path d="M9.5 5.5L16 12l-6.5 6.5" />,
  shield: <path d="M12 2.75l7.25 2.75v5.4c0 4.7-3.1 7.9-7.25 10.35C7.85 18.8 4.75 15.6 4.75 10.9V5.5L12 2.75z" />,
  shieldCheck: (
    <>
      <path d="M12 2.75l7.25 2.75v5.4c0 4.7-3.1 7.9-7.25 10.35C7.85 18.8 4.75 15.6 4.75 10.9V5.5L12 2.75z" />
      <path d="M8.75 11.75l2.25 2.25 4.25-4.75" />
    </>
  ),
  lock: (
    <>
      <rect x="6.25" y="10.75" width="11.5" height="8.5" rx="2" />
      <path d="M8.75 10.75V8a3.25 3.25 0 0 1 6.5 0v2.75" />
      <circle cx="12" cy="15" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  paperPlane: <path d="M20.75 3.25L10.5 13.5m10.25-10.25L14 20.75l-3.5-7.25-7.25-3.5 17.5-6.75z" />,
  wifi: (
    <>
      <path d="M4.75 12.25a10.5 10.5 0 0 1 14.5 0" />
      <path d="M7.75 15.25a6.25 6.25 0 0 1 8.5 0" />
      <circle cx="12" cy="18.5" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  speedometer: (
    <>
      <path d="M6.35 17.65A8 8 0 1 1 17.65 17.65" />
      <path d="M12 12.75l3.4-3.4" />
      <circle cx="12" cy="12.75" r="1.15" fill="currentColor" stroke="none" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M12 7.75V12l3 2.25" />
    </>
  ),
  folder: (
    <path d="M3.75 6.5c0-.97.78-1.75 1.75-1.75h3.9l2.1 2.5h6.75c.97 0 1.75.78 1.75 1.75v8.5c0 .97-.78 1.75-1.75 1.75H5.5c-.97 0-1.75-.78-1.75-1.75V6.5z" />
  ),
  document: (
    <>
      <path d="M13.75 3.25H7A1.75 1.75 0 0 0 5.25 5v14A1.75 1.75 0 0 0 7 20.75h10A1.75 1.75 0 0 0 18.75 19V8.25l-5-5z" />
      <path d="M13.75 3.25v5h5" />
    </>
  ),
  server: (
    <>
      <ellipse cx="12" cy="5.75" rx="7.25" ry="2.5" />
      <path d="M4.75 5.75v12.5c0 1.38 3.25 2.5 7.25 2.5s7.25-1.12 7.25-2.5V5.75" />
      <path d="M4.75 12c0 1.38 3.25 2.5 7.25 2.5s7.25-1.12 7.25-2.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M4.75 12a7.25 7.25 0 0 1 12.5-5l2 1.9" />
      <path d="M19.25 4.75V9H15" />
      <path d="M19.25 12a7.25 7.25 0 0 1-12.5 5l-2-1.9" />
      <path d="M4.75 19.25V15H9" />
    </>
  ),
  ellipsisVertical: (
    <>
      <circle cx="12" cy="5" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="19" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  play: <path d="M8.5 5.25v13.5L19 12 8.5 5.25z" fill="currentColor" />,
  image: (
    <>
      <rect x="3.75" y="4.75" width="16.5" height="14.5" rx="2" />
      <circle cx="9" cy="9.75" r="1.5" />
      <path d="M4.75 16.75l4.25-4.25 3.25 3.25 3.5-3.5 3.5 3.5" />
    </>
  ),
  music: (
    <>
      <path d="M9.25 17.25V6.5l9.5-1.75v10.75" />
      <circle cx="7.15" cy="17.25" r="2.1" />
      <circle cx="16.65" cy="15.5" r="2.1" />
    </>
  ),
  archive: (
    <>
      <path d="M3.75 12.75L5.5 5.75a1.25 1.25 0 0 1 1.2-.95h10.6c.57 0 1.06.38 1.2.95l1.75 7v5a1.5 1.5 0 0 1-1.5 1.5H5.25a1.5 1.5 0 0 1-1.5-1.5v-5z" />
      <path d="M3.75 13.25h5l1.5 2h3.5l1.5-2h5" />
    </>
  ),
  download: (
    <>
      <path d="M12 3.75v10m0 0-3.75-3.75M12 13.75l3.75-3.75" />
      <path d="M4.75 16v2.25c0 1.1.9 2 2 2h10.5a2 2 0 0 0 2-2V16" />
    </>
  ),
  chevronDown: <path d="M5.5 9.5L12 16l6.5-6.5" />,
  gear: (
    <>
      <path d="M18.74 10.32L21 10.65L21 13.35L18.74 13.68L17.96 15.58L19.32 17.41L17.41 19.32L15.58 17.96L13.68 18.74L13.35 21L10.65 21L10.32 18.74L8.42 17.96L6.59 19.32L4.68 17.41L6.04 15.58L5.26 13.68L3 13.35L3 10.65L5.26 10.32L6.04 8.42L4.68 6.59L6.59 4.68L8.42 6.04L10.32 5.26L10.65 3L13.35 3L13.68 5.26L15.58 6.04L17.41 4.68L19.32 6.59L17.96 8.42Z" />
      <circle cx="12" cy="12" r="3.1" />
    </>
  ),
  appGrid: (
    <>
      <rect x="4.25" y="4.25" width="6.5" height="6.5" rx="2" />
      <rect x="13.25" y="4.25" width="6.5" height="6.5" rx="2" />
      <rect x="4.25" y="13.25" width="6.5" height="6.5" rx="2" />
      <rect x="13.25" y="13.25" width="6.5" height="6.5" rx="2" />
    </>
  ),
}

export type IconName = keyof typeof ICONS

export function Icon({
  name,
  size = 18,
  className,
  strokeWidth = 1.5,
}: {
  name: IconName
  size?: number
  className?: string
  strokeWidth?: number
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  )
}

export function deviceIcon(name: string): IconName {
  const n = name.toLowerCase()
  if (n.includes('iphone') || n.includes('android') || n.includes('galaxy') || n.includes('pixel')) return 'phone'
  if (n.includes('macbook') || n.includes('laptop')) return 'laptop'
  return 'desktop'
}

// Colored rounded-square file-type tile (PDF red, ZIP violet, video blue…), like mobile FileTypeTile.
const FILE_KINDS: { exts: string[]; bg: string; icon: IconName; label?: string }[] = [
  { exts: ['pdf'], bg: '#E5484D', icon: 'download', label: 'PDF' },
  { exts: ['zip', 'rar', '7z', 'tar', 'gz'], bg: '#8B7CF6', icon: 'archive', label: 'ZIP' },
  { exts: ['mov', 'mp4', 'mkv', 'avi', 'webm'], bg: '#3B82F6', icon: 'play' },
  { exts: ['jpg', 'jpeg', 'png', 'heic', 'gif', 'webp'], bg: '#34B379', icon: 'image' },
  { exts: ['mp3', 'wav', 'flac', 'm4a', 'aac'], bg: '#F59E0B', icon: 'music' },
]

export function FileTypeTile({ name, size = 34 }: { name: string; size?: number }) {
  const hasExt = /\.[^.]+$/.test(name)
  const ext = hasExt ? (name.split('.').pop()?.toLowerCase() ?? '') : ''
  const kind = FILE_KINDS.find((k) => k.exts.includes(ext))
  const bg = kind?.bg ?? '#5B6470'
  const icon: IconName = kind?.icon ?? (hasExt ? 'document' : 'folder')
  return (
    <span className="file-tile" style={{ width: size, height: size, borderRadius: size * 0.3, background: bg }}>
      <Icon name={icon} size={kind?.label ? size * 0.4 : size * 0.5} strokeWidth={1.8} />
      {kind?.label && <span className="file-tile-label">{kind.label}</span>}
    </span>
  )
}

/** Generic app tile (rounded square + app-grid glyph) for .app bundles, matching FileTypeTile. */
export function AppTile({ size = 34 }: { size?: number }) {
  return (
    <span className="file-tile" style={{ width: size, height: size, borderRadius: size * 0.3, background: '#5B8DEF' }}>
      <Icon name="appGrid" size={size * 0.5} strokeWidth={1.8} />
    </span>
  )
}

export function StatCard({
  icon,
  value,
  label,
  green = false,
  labelFirst = false,
}: {
  icon: IconName
  value: string
  label: string
  green?: boolean
  labelFirst?: boolean
}) {
  const valueEl = <span className={`stat-value${green ? ' green' : ''}`}>{value}</span>
  const labelEl = <span className="stat-label">{label}</span>
  return (
    <div className="glass glass--small stat-card">
      <Icon name={icon} size={21} className="stat-icon" />
      {labelFirst ? (
        <>
          {labelEl}
          {valueEl}
        </>
      ) : (
        <>
          {valueEl}
          {labelEl}
        </>
      )}
    </div>
  )
}

export function ChannelBar({ label, percent }: { label: string; percent: number }) {
  const p = Math.min(100, Math.max(0, percent))
  return (
    <div className="channel-row">
      <Icon name="wifi" size={16} className="channel-icon" />
      <span className="channel-label">{label}</span>
      <div className="channel-track">
        <div className="channel-fill" style={{ width: `${p}%` }} />
      </div>
      <span className="channel-pct">{Math.round(p)}%</span>
    </div>
  )
}

export function CircularProgress({ percent, size = 120 }: { percent: number; size?: number }) {
  const stroke = 11
  const r = (size - stroke) / 2
  const circumference = 2 * Math.PI * r
  const offset = circumference * (1 - Math.min(100, Math.max(0, percent)) / 100)
  return (
    <div className="ring-wrap" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="ring-svg">
        <defs>
          <linearGradient id="qsRingGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#8CEBA6" />
            <stop offset="1" stopColor="#3FBA6C" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(255,255,255,0.1)" strokeWidth={stroke} fill="none" />
        <circle
          className="ring-fg"
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke="url(#qsRingGrad)"
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="ring-center">%{Math.round(percent)}</div>
    </div>
  )
}
