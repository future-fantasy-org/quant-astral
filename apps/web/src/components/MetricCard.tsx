import { HelpCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { trendClass } from '@/lib/format'

/** 指标卡：数值 + 符号双通道（颜色不单独表达正负） */
export function MetricCard({
  label,
  value,
  sub,
  tone,
  hint,
  className,
}: {
  label: string
  value: React.ReactNode
  sub?: string
  /** up/down 由调用方按指标语义决定；数字本身已带符号 */
  tone?: 'up' | 'down' | 'muted'
  hint?: string
  className?: string
}) {
  const toneClass = tone === 'up' ? 'text-up' : tone === 'down' ? 'text-down' : 'text-ink'
  return (
    <div className={cn('rounded-xl border border-line bg-surface px-3.5 py-3', className)}>
      <div className="flex items-center gap-1 text-xs text-muted">
        <span>{label}</span>
        {hint && (
          <Tooltip>
            <TooltipTrigger asChild>
              <HelpCircle size={12} className="cursor-help opacity-60" />
            </TooltipTrigger>
            <TooltipContent>{hint}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className={cn('tnum mt-1 text-[19px] font-semibold leading-tight tracking-tight', toneClass)}>{value}</div>
      {sub && <div className={cn('mt-0.5 text-xs', tone ? trendClass(null) : 'text-muted')}>{sub}</div>}
    </div>
  )
}
