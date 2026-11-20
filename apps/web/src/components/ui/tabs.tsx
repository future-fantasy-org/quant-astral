import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cn } from '@/lib/utils'

export const Tabs = TabsPrimitive.Root

/** .tab：7px 圆角、active=tint 底 accent-strong 字 */
export function TabsList({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn('flex flex-wrap items-center gap-[5px]', className)}
      {...props}
    />
  )
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'cursor-pointer rounded-[7px] border border-transparent bg-transparent px-[11px] py-[6px] font-[560] text-muted',
        'hover:bg-soft data-[state=active]:bg-tint data-[state=active]:text-accent-strong',
        className,
      )}
      {...props}
    />
  )
}

export const TabsContent = TabsPrimitive.Content
