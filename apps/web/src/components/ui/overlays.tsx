import React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu'
import * as SelectPrimitive from '@radix-ui/react-select'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { cn } from '@/lib/utils'
import { Icon } from './icons'
import { useAppStore } from '@/store/appStore'

/* ---------------- Dialog (Radix) ---------------- */
export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

export function DialogContent({
  className,
  children,
  title,
  description,
  size = 'md',
}: {
  className?: string
  children: React.ReactNode
  title?: React.ReactNode
  description?: string
  size?: 'sm' | 'md' | 'lg' | 'xl'
}) {
  const widthCls =
    size === 'sm'
      ? 'max-w-[440px]'
      : size === 'lg'
      ? 'max-w-[780px]'
      : size === 'xl'
      ? 'max-w-[980px]'
      : 'max-w-[560px]'
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[3px] animate-in fade-in" />
      <DialogPrimitive.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-50 w-[calc(100vw-20px)] sm:w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 max-h-[90dvh] sm:max-h-[86vh] flex flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl',
          widthCls,
          className
        )}
      >
        {title && (
          <div className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5 sm:py-4 border-b border-border shrink-0">
            <div className="min-w-0">
              <DialogPrimitive.Title className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
                {title}
              </DialogPrimitive.Title>
              {description && (
                <DialogPrimitive.Description className="text-xs text-muted-foreground mt-0.5">
                  {description}
                </DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close
              aria-label="关闭"
              className="h-7 w-7 rounded-md inline-flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer shrink-0"
            >
              <Icon name="x" size={15} />
            </DialogPrimitive.Close>
          </div>
        )}
        <div className="flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

/* ---------------- Sheet / Slide-Over Drawer (Radix Dialog) ---------------- */
export function SheetContent({
  children,
  title,
  description,
  wide = false,
  side = 'right',
  className,
}: {
  children: React.ReactNode
  title: React.ReactNode
  description?: string
  wide?: boolean
  side?: 'left' | 'right'
  className?: string
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px]" />
      <DialogPrimitive.Content
        className={cn(
          'fixed top-0 bottom-0 z-50 flex flex-col bg-card border-border shadow-2xl w-[calc(100vw-20px)] sm:w-[calc(100vw-24px)] pb-safe',
          side === 'left' ? 'left-0 border-r' : 'right-0 border-l',
          wide ? 'max-w-[680px]' : 'max-w-[430px]',
          className
        )}
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5 sm:py-4 border-b border-border shrink-0 pt-safe">
          <div className="min-w-0">
            <DialogPrimitive.Title className="text-[15px] font-semibold">{title}</DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className="text-xs text-muted-foreground mt-0.5">
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          <DialogPrimitive.Close
            aria-label="关闭面板"
            className="h-7 w-7 rounded-md inline-flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer shrink-0"
          >
            <Icon name="x" size={15} />
          </DialogPrimitive.Close>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

/* ---------------- DropdownMenu (Radix) ---------------- */
export const DropdownMenu = DropdownPrimitive.Root
export const DropdownMenuTrigger = DropdownPrimitive.Trigger

export function DropdownMenuContent({
  className,
  align = 'start',
  sideOffset = 6,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.Content>) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 min-w-[168px] overflow-hidden rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg',
          className
        )}
        {...props}
      />
    </DropdownPrimitive.Portal>
  )
}

export function DropdownMenuItem({
  className,
  active,
  danger,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.Item> & { active?: boolean; danger?: boolean }) {
  return (
    <DropdownPrimitive.Item
      className={cn(
        'relative flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] outline-none transition-colors focus:bg-muted',
        active && 'bg-accent text-accent-foreground font-medium',
        danger && 'text-err focus:bg-err-soft focus:text-err',
        className
      )}
      {...props}
    />
  )
}

export function DropdownMenuSeparator() {
  return <DropdownPrimitive.Separator className="my-1 h-px bg-border" />
}

/* ---------------- Tabs (Radix) ---------------- */
export const Tabs = TabsPrimitive.Root

export function TabsList({
  className,
  variant = 'underline',
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & { variant?: 'underline' | 'segmented' }) {
  return (
    <TabsPrimitive.List
      className={cn(
        variant === 'segmented'
          ? 'inline-flex items-center rounded-lg bg-muted p-0.5 border border-border gap-0.5 shrink-0 max-w-full overflow-x-auto scrollbar-none'
          : 'flex items-center gap-1 border-b border-border overflow-x-auto scrollbar-none shrink-0 min-h-[38px]',
        className
      )}
      {...props}
    />
  )
}

export function TabsTrigger({
  className,
  variant = 'underline',
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger> & { variant?: 'underline' | 'segmented' }) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-all select-none',
        variant === 'segmented'
          ? 'h-6.5 px-2.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-2xs'
          : 'px-2.5 sm:px-3 py-2 text-xs sm:text-[12.5px] font-medium text-muted-foreground border-b-2 border-transparent -mb-px hover:text-foreground data-[state=active]:text-primary data-[state=active]:border-primary data-[state=active]:font-semibold',
        className
      )}
      {...props}
    />
  )
}

export const TabsContent = TabsPrimitive.Content

/* ---------------- Tooltip (Radix) ---------------- */
export const TooltipProvider = TooltipPrimitive.Provider

export function QuickTooltip({
  label,
  side = 'right',
  children,
}: {
  label: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  children: React.ReactNode
}) {
  return (
    <TooltipPrimitive.Root delayDuration={180}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={8}
          className="z-50 rounded-md bg-foreground px-2.5 py-1 text-[11.5px] font-medium text-background shadow-md"
        >
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

/* ---------------- SelectBox (Radix Select) ---------------- */
export function SelectBox({
  value,
  onValueChange,
  options,
  placeholder = '请选择',
  className,
}: {
  value: string
  onValueChange: (val: string) => void
  options: { value: string; label: string }[]
  placeholder?: string
  className?: string
}) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={onValueChange}>
      <SelectPrimitive.Trigger
        className={cn(
          'inline-flex h-8 items-center justify-between gap-2 rounded-lg border border-input bg-card px-2.5 text-xs text-foreground whitespace-nowrap transition-colors cursor-pointer select-none hover:border-primary/45 focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15',
          className
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <Icon name="chevronDown" size={12} className="text-muted-foreground shrink-0" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={5}
          className="z-50 min-w-[var(--radix-select-trigger-width)] max-h-[260px] overflow-hidden rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl"
        >
          <SelectPrimitive.Viewport className="flex flex-col gap-0.5">
            {options.map((opt) => (
              <SelectPrimitive.Item
                key={opt.value}
                value={opt.value}
                className="relative flex cursor-pointer select-none items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-xs outline-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=checked]:font-semibold data-[state=checked]:text-primary"
              >
                <SelectPrimitive.ItemText>{opt.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator>
                  <Icon name="check" size={12} className="text-primary shrink-0" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}

/* ---------------- Toast Viewport ---------------- */
export function ToastViewport() {
  const toasts = useAppStore((s) => s.toasts)
  const dismiss = useAppStore((s) => s.dismissToast)
  if (!toasts.length) return null
  return (
    <div className="fixed left-3 right-3 top-3 sm:left-auto sm:right-5 sm:top-4 z-[100] flex flex-col gap-2 items-stretch sm:items-end pointer-events-none">
      {toasts.map((t) => {
        const ic = t.variant === 'success' ? 'checkCircle' : t.variant === 'error' ? 'alertCircle' : t.variant === 'warning' ? 'alertTriangle' : 'info'
        const col = t.variant === 'success' ? 'text-ok' : t.variant === 'error' ? 'text-err' : t.variant === 'warning' ? 'text-warn' : 'text-primary'
        return (
          <div
            key={t.id}
            onClick={() => dismiss(t.id)}
            className="pointer-events-auto cursor-pointer w-full sm:min-w-[260px] sm:max-w-[390px] rounded-xl border border-border bg-popover px-3.5 py-2.5 shadow-lg flex items-start gap-2.5"
          >
            <Icon name={ic} size={16} className={cn('mt-0.5', col)} />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-foreground">{t.title}</div>
              {t.description && <div className="text-[11.5px] text-muted-foreground mt-0.5 leading-snug">{t.description}</div>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
