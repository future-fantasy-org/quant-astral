import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/** .badge：20px 圆角胶囊、3px 8px 内距、590 字重；tone 与原型一致 */
const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full px-2 py-[3px] text-[0.79rem] font-[590] whitespace-nowrap',
  {
    variants: {
      tone: {
        default: 'bg-[var(--badge-bg)] text-[var(--badge-ink)]',
        good: 'bg-[var(--good-bg)] text-positive',
        warn: 'bg-[var(--warn-bg)] text-[var(--warn-ink)]',
        bad: 'bg-[var(--bad-bg)] text-negative',
        accent: 'bg-tint text-accent-strong',
        outline: 'border border-line text-muted',
      },
    },
    defaultVariants: { tone: 'default' },
  },
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />
}

export { badgeVariants }
