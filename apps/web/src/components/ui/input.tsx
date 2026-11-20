import * as React from 'react'
import { cn } from '@/lib/utils'

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'w-full min-w-0 rounded-lg border border-line bg-paper px-[11px] py-[8px] outline-none',
        'placeholder:text-muted focus-visible:border-accent disabled:opacity-55',
        className,
      )}
      {...props}
    />
  ),
)
Input.displayName = 'Input'

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'w-full min-w-0 resize-y rounded-lg border border-line bg-paper px-[11px] py-[8px] outline-none',
      'placeholder:text-muted focus-visible:border-accent',
      className,
    )}
    {...props}
  />
))
Textarea.displayName = 'Textarea'

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      'w-full min-w-0 rounded-lg border border-line bg-paper px-[11px] py-[8px] outline-none',
      'focus-visible:border-accent',
      className,
    )}
    {...props}
  />
))
Select.displayName = 'Select'
