import { useMemo, useRef, useEffect } from 'react'
import { cn } from '@/lib/utils'
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react'
import type { ValidationError } from '@/types/api'

/**
 * 轻量代码编辑器：行号 + 等宽 + 错误行标记。
 * 采用 overlay 方式让 textarea 与行号同步滚动。
 */
export function CodeEditor({
  value,
  onChange,
  errors,
  validating,
  minHeight = 320,
  className,
  readOnly,
}: {
  value: string
  onChange?: (v: string) => void
  errors?: ValidationError[]
  validating?: boolean
  minHeight?: number
  className?: string
  readOnly?: boolean
}) {
  const taRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const lineCount = useMemo(() => Math.max(value.split('\n').length, 12), [value])
  const errorLines = useMemo(() => new Set((errors ?? []).map((e) => e.line).filter((l): l is number => l != null)), [errors])

  useEffect(() => {
    const ta = taRef.current
    const g = gutterRef.current
    if (!ta || !g) return
    const sync = () => {
      g.scrollTop = ta.scrollTop
    }
    ta.addEventListener('scroll', sync)
    return () => ta.removeEventListener('scroll', sync)
  }, [])

  return (
    <div className={cn('overflow-hidden rounded-xl border border-line bg-surface-2', className)}>
      <div className="flex" style={{ minHeight }}>
        <div
          ref={gutterRef}
          aria-hidden
          className="tnum max-h-[520px] shrink-0 select-none overflow-hidden border-r border-line bg-surface-3/60 px-2 py-2.5 text-right font-mono text-xs leading-[1.65] text-muted/80"
          style={{ minHeight }}
        >
          {Array.from({ length: lineCount }).map((_, i) => (
            <div key={i} className={cn(errorLines.has(i + 1) && 'font-bold text-down')}>
              {i + 1}
            </div>
          ))}
        </div>
        <textarea
          ref={taRef}
          value={value}
          readOnly={readOnly}
          spellCheck={false}
          aria-label="策略代码编辑器"
          onChange={(e) => onChange?.(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              e.preventDefault()
              const ta = e.currentTarget
              const start = ta.selectionStart
              const end = ta.selectionEnd
              const next = value.slice(0, start) + '    ' + value.slice(end)
              onChange?.(next)
              requestAnimationFrame(() => ta.setSelectionRange(start + 4, start + 4))
            }
          }}
          className="max-h-[520px] min-h-0 w-full flex-1 resize-y bg-transparent p-2.5 font-mono text-xs leading-[1.65] text-ink outline-none"
          style={{ minHeight }}
        />
      </div>
      {errors && errors.length > 0 && (
        <div className="border-t border-line bg-down-bg/40 px-3 py-2">
          <ul className="grid gap-1 text-xs text-down">
            {errors.map((e, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <AlertCircle size={13} className="mt-0.5 shrink-0" />
                <span>
                  {e.line != null && <b className="tnum">第 {e.line} 行{e.col != null ? `:${e.col}` : ''} · </b>}
                  {e.message}
                  {e.category && <span className="opacity-60">（{e.category}）</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {errors && errors.length === 0 && !validating && (
        <div className="flex items-center gap-1.5 border-t border-line px-3 py-1.5 text-xs text-up">
          <CheckCircle2 size={13} /> 校验通过
        </div>
      )}
      {validating && (
        <div className="flex items-center gap-1.5 border-t border-line px-3 py-1.5 text-xs text-muted">
          <Loader2 size={13} className="animate-spin" /> 校验中…
        </div>
      )}
    </div>
  )
}
