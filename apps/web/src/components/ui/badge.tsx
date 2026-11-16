import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const badgeVariants = cva(
  'inline-flex items-center gap-1 whitespace-nowrap rounded-full border-transparent px-2 py-0.5 text-xs font-medium',
  {
    variants: {
      variant: {
        default: 'bg-accent-tint text-accent-strong',
        neutral: 'bg-surface-3 text-muted',
        good: 'bg-up-bg text-up',
        warn: 'bg-warn-bg text-warn',
        bad: 'bg-down-bg text-down',
        outline: 'border-line bg-surface text-muted',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />
}

export { Badge, badgeVariants }
