import * as React from 'react'
import { cn } from '@/lib/utils'

/** .empty：居中 muted 空态 */
export function Empty({
  title,
  description,
  icon,
  className,
  children,
}: {
  title: string
  description?: React.ReactNode
  icon?: React.ReactNode
  className?: string
  children?: React.ReactNode
}) {
  return (
    <div className={cn('flex flex-col items-center gap-2 px-3.5 py-8 text-center text-muted', className)}>
      {icon}
      <h3 className="text-ink">{title}</h3>
      {description ? <p className="text-sm">{description}</p> : null}
      {children}
    </div>
  )
}

/** 加载/错误/空 三态包装（契约 §9：所有列表页三态） */
export function ListState({
  loading,
  error,
  empty,
  onRetry,
  children,
}: {
  loading: boolean
  error: unknown
  empty?: React.ReactNode
  onRetry?: () => void
  children: React.ReactNode
}) {
  if (loading) {
    return (
      <div className="grid gap-2.5 p-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-10 animate-pulse rounded-lg bg-soft" />
        ))}
      </div>
    )
  }
  if (error) {
    return (
      <Empty
        title="加载失败"
        description={(error as Error)?.message ?? String(error)}
        className="py-10"
      >
        {onRetry ? (
          <button type="button" className="btn-link text-accent underline" onClick={onRetry}>
            重试
          </button>
        ) : null}
      </Empty>
    )
  }
  return <>{empty ?? children}</>
}
