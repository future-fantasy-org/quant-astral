import { useMemo } from 'react'

/** 轻量 SVG 迷你净值曲线（卡片缩略图用） */
export function Sparkline({
  data,
  width = 140,
  height = 36,
  positive,
  className,
}: {
  data: { value?: number; equity?: number }[] | number[] | null | undefined
  width?: number
  height?: number
  positive?: boolean
  className?: string
}) {
  const values = useMemo(
    () => (data ?? []).map((d) => (typeof d === 'number' ? d : (d.value ?? d.equity ?? 0))).filter((v) => Number.isFinite(v)),
    [data],
  )
  if (values.length < 2) return <div className="grid h-9 items-center text-[10px] text-muted/50">暂无曲线</div>
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * (width - 2) + 1
    const y = height - 2 - ((v - min) / span) * (height - 4)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const up = positive ?? values[values.length - 1] >= values[0]
  const color = up ? 'var(--qa-up)' : 'var(--qa-down)'
  const id = useMemo(() => `sg-${Math.random().toString(36).slice(2)}`, [])
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`1,${height - 1} ${pts.join(' ')} ${width - 1},${height - 1}`} fill={`url(#${id})`} />
      <polyline points={pts.join(' ')} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}
