import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function PageHeader({
  title,
  description,
  actions,
  className,
  icon,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
  icon?: ReactNode
}) {
  return (
    <div className={cn('flex flex-wrap items-end justify-between gap-3 pb-4', className)}>
      <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-[19px] font-bold tracking-tight text-ink">
          {icon}
          {title}
        </h1>
        {description && <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}
