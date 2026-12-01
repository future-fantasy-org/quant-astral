import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { Icon } from './icons'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const MONTHS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']

function parseISO(val?: string): { y: number; m: number; d: number } | null {
  if (!val) return null
  const m = val.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  if (mo < 0 || mo > 11 || d < 1 || d > 31) return null
  return { y, m: mo, d }
}

function toISO(y: number, m: number, d: number): string {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

function todayParts() {
  const now = new Date()
  return { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() }
}

function shiftYears(years: number): string {
  const dt = new Date()
  dt.setFullYear(dt.getFullYear() + years)
  return toISO(dt.getFullYear(), dt.getMonth(), dt.getDate())
}

export function DatePicker({
  value,
  onChange,
  placeholder = '选择日期',
  className,
  minDate,
  maxDate,
}: {
  value?: string
  onChange: (next: string) => void
  placeholder?: string
  className?: string
  minDate?: string
  maxDate?: string
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const parsed = useMemo(() => parseISO(value), [value])
  const today = useMemo(() => todayParts(), [])
  const todayISO = useMemo(() => toISO(today.y, today.m, today.d), [today])

  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'days' | 'months' | 'years'>('days')
  const [viewYear, setViewYear] = useState(parsed?.y ?? today.y)
  const [viewMonth, setViewMonth] = useState(parsed?.m ?? today.m)
  const [pos, setPos] = useState<{ top: number; left: number; flipUp: boolean }>({ top: 0, left: 0, flipUp: false })

  useEffect(() => {
    if (open && parsed) {
      setViewYear(parsed.y)
      setViewMonth(parsed.m)
      setView('days')
    }
  }, [open, parsed])

  const updatePos = () => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const panelW = Math.min(284, window.innerWidth - 24)
    const panelH = 336
    const flipUp = rect.bottom + panelH + 12 > window.innerHeight && rect.top > panelH + 12
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - panelW - 12))
    const rawTop = flipUp ? rect.top - panelH - 6 : rect.bottom + 6
    const top = Math.max(12, Math.min(rawTop, window.innerHeight - panelH - 12))
    setPos({ top, left, flipUp })
  }

  useEffect(() => {
    if (!open) return
    updatePos()
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onReflow = () => updatePos()
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onReflow)
    window.addEventListener('scroll', onReflow, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onReflow)
      window.removeEventListener('scroll', onReflow, true)
    }
  }, [open])

  // Build 42-day (6 weeks) Monday-first grid
  const daysGrid = useMemo(() => {
    const first = new Date(viewYear, viewMonth, 1)
    const startOffset = (first.getDay() + 6) % 7 // Monday = 0
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
    const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate()

    const cells: { y: number; m: number; d: number; iso: string; inMonth: boolean }[] = []
    for (let i = startOffset - 1; i >= 0; i--) {
      const d = prevMonthDays - i
      const dt = new Date(viewYear, viewMonth - 1, d)
      cells.push({
        y: dt.getFullYear(),
        m: dt.getMonth(),
        d: dt.getDate(),
        iso: toISO(dt.getFullYear(), dt.getMonth(), dt.getDate()),
        inMonth: false,
      })
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ y: viewYear, m: viewMonth, d, iso: toISO(viewYear, viewMonth, d), inMonth: true })
    }
    let nextD = 1
    while (cells.length < 42) {
      const dt = new Date(viewYear, viewMonth + 1, nextD++)
      cells.push({
        y: dt.getFullYear(),
        m: dt.getMonth(),
        d: dt.getDate(),
        iso: toISO(dt.getFullYear(), dt.getMonth(), dt.getDate()),
        inMonth: false,
      })
    }
    return cells
  }, [viewYear, viewMonth])

  const decadeStart = Math.floor(viewYear / 12) * 12
  const yearsGrid = Array.from({ length: 12 }, (_, i) => decadeStart + i)

  const handleSelectISO = (iso: string) => {
    if (minDate && iso < minDate) return
    if (maxDate && iso > maxDate) return
    onChange(iso)
    setOpen(false)
  }

  const prevStep = () => {
    if (view === 'years') {
      setViewYear((y) => y - 12)
    } else if (view === 'months') {
      setViewYear((y) => y - 1)
    } else if (viewMonth === 0) {
      setViewMonth(11)
      setViewYear((y) => y - 1)
    } else {
      setViewMonth((m) => m - 1)
    }
  }

  const nextStep = () => {
    if (view === 'years') {
      setViewYear((y) => y + 12)
    } else if (view === 'months') {
      setViewYear((y) => y + 1)
    } else if (viewMonth === 11) {
      setViewMonth(0)
      setViewYear((y) => y + 1)
    } else {
      setViewMonth((m) => m + 1)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'flex h-8 w-full items-center justify-between gap-2 rounded-lg border border-input bg-card px-2.5 text-xs transition-all cursor-pointer select-none',
          'hover:border-primary/45 focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15',
          open && 'border-primary ring-2 ring-primary/15',
          className
        )}
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <Icon name="calendar" size={13} className="text-muted-foreground shrink-0" />
          <span className={cn('font-mono tabular-nums truncate', value ? 'text-foreground' : 'text-muted-foreground')}>
            {value || placeholder}
          </span>
        </span>
        <Icon
          name="chevronDown"
          size={12}
          className={cn('text-muted-foreground/70 shrink-0 transition-transform duration-150', open && 'rotate-180')}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={{ top: pos.top, left: pos.left }}
            className="fixed z-[90] w-[284px] rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-xl select-none"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-1 mb-2.5">
              <button
                type="button"
                onClick={prevStep}
                aria-label="上一区间"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <Icon name="chevronLeft" size={14} />
              </button>

              <button
                type="button"
                onClick={() => setView((v) => (v === 'days' ? 'months' : v === 'months' ? 'years' : 'days'))}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[13px] font-semibold tracking-tight hover:bg-muted transition-colors cursor-pointer"
              >
                <span className="font-mono tabular-nums">
                  {view === 'years'
                    ? `${decadeStart} – ${decadeStart + 11}`
                    : view === 'months'
                      ? `${viewYear} 年`
                      : `${viewYear} 年 ${viewMonth + 1} 月`}
                </span>
                <Icon name="chevronDown" size={11} className="text-muted-foreground" />
              </button>

              <button
                type="button"
                onClick={nextStep}
                aria-label="下一区间"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <Icon name="chevronRight" size={14} />
              </button>
            </div>

            {/* Body */}
            {view === 'days' && (
              <>
                <div className="grid grid-cols-7 gap-0.5 mb-1">
                  {WEEKDAYS.map((w) => (
                    <div
                      key={w}
                      className="h-6 flex items-center justify-center text-[11px] font-medium text-muted-foreground"
                    >
                      {w}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-0.5">
                  {daysGrid.map((c) => {
                    const selected = value === c.iso
                    const isToday = todayISO === c.iso
                    const disabled = Boolean((minDate && c.iso < minDate) || (maxDate && c.iso > maxDate))
                    return (
                      <button
                        key={c.iso}
                        type="button"
                        disabled={disabled}
                        onClick={() => handleSelectISO(c.iso)}
                        className={cn(
                          'h-8 w-full rounded-lg font-mono tabular-nums text-[12px] transition-all flex items-center justify-center cursor-pointer',
                          !c.inMonth && !selected && 'text-muted-foreground/35',
                          c.inMonth && !selected && 'text-foreground hover:bg-accent hover:text-accent-foreground',
                          isToday && !selected && 'ring-1 ring-primary/45 text-primary font-semibold',
                          selected && 'bg-primary text-primary-foreground font-semibold shadow-xs',
                          disabled && 'opacity-25 pointer-events-none'
                        )}
                      >
                        {c.d}
                      </button>
                    )
                  })}
                </div>
              </>
            )}

            {view === 'months' && (
              <div className="grid grid-cols-3 gap-1.5 py-1.5">
                {MONTHS.map((label, idx) => {
                  const active = parsed?.y === viewYear && parsed?.m === idx
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => {
                        setViewMonth(idx)
                        setView('days')
                      }}
                      className={cn(
                        'h-9 rounded-xl text-xs font-medium transition-colors cursor-pointer',
                        active
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-foreground hover:bg-accent hover:text-accent-foreground'
                      )}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            )}

            {view === 'years' && (
              <div className="grid grid-cols-3 gap-1.5 py-1.5">
                {yearsGrid.map((yr) => {
                  const active = parsed?.y === yr
                  return (
                    <button
                      key={yr}
                      type="button"
                      onClick={() => {
                        setViewYear(yr)
                        setView('months')
                      }}
                      className={cn(
                        'h-9 rounded-xl font-mono tabular-nums text-xs font-medium transition-colors cursor-pointer',
                        active
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-foreground hover:bg-accent hover:text-accent-foreground'
                      )}
                    >
                      {yr}
                    </button>
                  )
                })}
              </div>
            )}

            {/* Quick Quant Presets Footer */}
            <div className="mt-2.5 pt-2 border-t border-border flex items-center justify-between gap-1">
              {[
                { label: '今天', iso: todayISO },
                { label: '今年初', iso: `${today.y}-01-01` },
                { label: '近1年', iso: shiftYears(-1) },
                { label: '近3年', iso: shiftYears(-3) },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => handleSelectISO(preset.iso)}
                  className="flex-1 h-6.5 rounded-md text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
