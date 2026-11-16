import { AlertTriangle, Inbox, Loader2, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'
import type { ReactNode } from 'react'

export function LoadingPane({ label = '加载中…', className }: { label?: string; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2.5 py-16 text-muted', className)} role="status">
      <Loader2 size={22} className="animate-spin text-accent" />
      <p className="text-[13px]">{label}</p>
    </div>
  )
}

export function SkeletonCards({ n = 6, className }: { n?: number; className?: string }) {
  return (
    <div className={cn('grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4', className)}>
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="h-40 animate-pulse rounded-2xl border border-line bg-surface" />
      ))}
    </div>
  )
}

export function EmptyPane({
  title,
  hint,
  action,
  className,
}: {
  title: string
  hint?: string
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 py-16 text-center', className)}>
      <div className="grid size-11 place-items-center rounded-2xl bg-surface-3 text-muted">
        <Inbox size={20} />
      </div>
      <p className="font-medium text-ink">{title}</p>
      {hint && <p className="max-w-sm text-[13px] leading-relaxed text-muted">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

export function ErrorPane({
  error,
  onRetry,
  className,
}: {
  error: unknown
  onRetry?: () => void
  className?: string
}) {
  const msg =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '加载失败'
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 py-14 text-center', className)} role="alert">
      <div className="grid size-11 place-items-center rounded-2xl bg-down-bg text-down">
        <AlertTriangle size={20} />
      </div>
      <p className="font-medium text-ink">出错了</p>
      <p className="max-w-md text-[13px] leading-relaxed text-muted">{msg}</p>
      {onRetry && (
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RefreshCw /> 重试
        </Button>
      )}
    </div>
  )
}
