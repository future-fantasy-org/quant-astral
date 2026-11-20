import * as React from 'react'
import { cn } from '@/lib/utils'

/** .card：paper 底、line 边、12px 圆角、16px 内距 */
export const Card = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'min-w-0 rounded-card border border-line bg-paper p-4 text-left',
        className,
      )}
      {...props}
    />
  ),
)
Card.displayName = 'Card'

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn('text-[1rem] font-semibold', className)} {...props} />
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-sm text-muted', className)} {...props} />
}
