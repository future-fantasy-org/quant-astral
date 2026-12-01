import React from 'react'
import { Slot } from '@radix-ui/react-slot'
import * as SwitchPrimitive from '@radix-ui/react-switch'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/* ---------------- Button ---------------- */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:brightness-110 active:scale-[0.99]',
        secondary: 'bg-card text-foreground border border-border shadow-2xs hover:bg-card-subtle hover:border-foreground/20',
        soft: 'bg-accent text-accent-foreground hover:bg-primary/15',
        ghost: 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground',
        destructive: 'bg-destructive text-destructive-foreground hover:brightness-110',
        'destructive-soft': 'bg-err-soft text-err border border-err/25 hover:bg-err hover:text-white',
        'pos-soft': 'bg-ok-soft text-ok border border-ok/25 hover:bg-ok hover:text-white',
      },
      size: {
        xs: 'h-6.5 px-2 text-[0.6875rem] rounded-md',
        sm: 'h-7.5 px-2.5 text-xs rounded-md',
        default: 'h-8.5 px-3.5 text-[0.8125rem]',
        lg: 'h-10 px-5 text-sm',
        icon: 'h-7.5 w-7.5 p-0 rounded-md',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
  }
)
Button.displayName = 'Button'

/* ---------------- Badge ---------------- */
const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.6875rem] font-medium whitespace-nowrap leading-none',
  {
    variants: {
      variant: {
        neutral: 'bg-muted text-muted-foreground',
        accent: 'bg-accent text-accent-foreground',
        ok: 'bg-ok-soft text-ok',
        err: 'bg-err-soft text-err',
        pos: 'bg-pos-soft text-pos',
        neg: 'bg-neg-soft text-neg',
        warn: 'bg-warn-soft text-warn',
        brass: 'bg-brass-soft text-brass',
      },
    },
    defaultVariants: { variant: 'neutral' },
  }
)

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />
}

export function MarketBadge({ market, refMarket }: { market?: string; refMarket?: string }) {
  if (refMarket === 'etf' || market === 'etf') return <Badge variant="ok">ETF</Badge>
  if (market === 'futures') return <Badge variant="brass">期货</Badge>
  return <Badge variant="accent">股票</Badge>
}

export function StatusBadge({ status }: { status?: string }) {
  switch (status) {
    case 'succeeded':
    case 'completed':
    case 'verified':
    case 'passed':
      return (
        <Badge variant="ok">
          <span className="h-1.5 w-1.5 rounded-full bg-ok" />
          已完成
        </Badge>
      )
    case 'running':
    case 'queued':
    case 'starting':
      return (
        <Badge variant="accent">
          <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
          {status === 'queued' ? '排队中' : '运行中'}
        </Badge>
      )
    case 'failed':
      return (
        <Badge variant="err">
          <span className="h-1.5 w-1.5 rounded-full bg-err" />
          失败
        </Badge>
      )
    case 'cancelled':
    case 'cancelling':
      return (
        <Badge variant="warn">
          <span className="h-1.5 w-1.5 rounded-full bg-warn" />
          已取消
        </Badge>
      )
    case 'stopped':
      return (
        <Badge variant="neutral">
          <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/60" />
          已停止
        </Badge>
      )
    default:
      return (
        <Badge variant="warn">
          <span className="h-1.5 w-1.5 rounded-full bg-warn" />
          {status || '草稿'}
        </Badge>
      )
  }
}

/* ---------------- Card ---------------- */
export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-xl border border-border bg-card text-card-foreground shadow-[0_1px_2px_rgba(15,20,32,0.03)] shrink-0',
        className
      )}
      {...props}
    />
  )
}

/* ---------------- Input & Textarea ---------------- */
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'flex h-8.5 w-full rounded-lg border border-input bg-card px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground/65 transition-colors focus-visible:outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-primary/12 disabled:opacity-50',
        className
      )}
      {...props}
    />
  )
)
Input.displayName = 'Input'

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        'flex min-h-[76px] w-full rounded-lg border border-input bg-card px-3 py-2 text-[13px] text-foreground placeholder:text-muted-foreground/65 transition-colors focus-visible:outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-primary/12 disabled:opacity-50',
        className
      )}
      {...props}
    />
  )
)
Textarea.displayName = 'Textarea'

/* ---------------- Switch (Radix) ---------------- */
export const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitive.Root
    ref={ref}
    className={cn(
      'peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-muted transition-colors data-[state=checked]:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
      className
    )}
    {...props}
  >
    <SwitchPrimitive.Thumb className="pointer-events-none block h-4 w-4 rounded-full bg-white shadow-xs transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0.5" />
  </SwitchPrimitive.Root>
))
Switch.displayName = 'Switch'

/* ---------------- Progress ---------------- */
export function Progress({ value = 0, className }: { value?: number; className?: string }) {
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}>
      <div
        className="h-full rounded-full bg-primary transition-all duration-300"
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  )
}

/* ---------------- KPI Strip (Hairline Architectural Grid) ---------------- */
export interface KpiItem {
  label: string
  value: string
  sub?: string
  valueClass?: string
}

export function KpiStrip({ items, cols, className }: { items: KpiItem[]; cols?: 3 | 4 | 5; className?: string }) {
  const gridCls =
    cols === 3
      ? 'grid-cols-3'
      : cols === 4
      ? 'grid-cols-2 md:grid-cols-4'
      : cols === 5
      ? 'grid-cols-2 md:grid-cols-5'
      : 'grid-cols-2 md:grid-cols-4'

  return (
    <div
      className={cn(
        'grid gap-px overflow-hidden rounded-xl border border-border bg-border shadow-[0_1px_2px_rgba(15,20,32,0.03)] shrink-0',
        gridCls,
        className
      )}
    >
      {items.map((it, idx) => (
        <div
          key={idx}
          className={cn(
            'flex flex-col gap-1 bg-card px-3 py-2.5 sm:px-4 sm:py-3 min-w-0 overflow-hidden',
            cols === 5 && idx === 4 && 'col-span-2 md:col-span-1'
          )}
        >
          <span className="text-[0.6875rem] text-muted-foreground truncate">{it.label}</span>
          <span className={cn('font-mono tabular-nums text-[0.95rem] sm:text-[1.0625rem] font-semibold tracking-tight truncate', it.valueClass)}>
            {it.value}
          </span>
          {it.sub && <span className="text-[0.6875rem] text-muted-foreground truncate">{it.sub}</span>}
        </div>
      ))}
    </div>
  )
}

/* ---------------- Empty State ---------------- */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ReactNode
  title: string
  description?: string
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center py-12 px-6 gap-2', className)}>
      {icon && (
        <div className="h-10 w-10 rounded-xl bg-muted flex items-center justify-center text-muted-foreground mb-1">
          {icon}
        </div>
      )}
      <div className="text-sm font-semibold text-foreground">{title}</div>
      {description && <div className="text-xs text-muted-foreground max-w-md leading-relaxed">{description}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
