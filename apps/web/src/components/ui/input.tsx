import * as React from 'react'
import { cn } from '@/lib/utils'

const base =
  'w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[13px] text-ink placeholder:text-muted/70 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:border-accent/60'

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => <input ref={ref} type={type} className={cn(base, 'h-8.5', className)} {...props} />,
)
Input.displayName = 'Input'

const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => <textarea ref={ref} className={cn(base, 'min-h-20 resize-y py-2', className)} {...props} />,
)
Textarea.displayName = 'Textarea'

const Label = React.forwardRef<HTMLLabelElement, React.LabelHTMLAttributes<HTMLLabelElement>>(
  ({ className, ...props }, ref) => (
    // eslint-disable-next-line jsx-a11y/label-has-associated-control
    <label ref={ref} className={cn('text-[13px] font-medium text-ink', className)} {...props} />
  ),
)
Label.displayName = 'Label'

const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select ref={ref} className={cn(base, 'h-8.5 cursor-pointer appearance-none bg-[length:14px] pr-7', className)}
      style={{
        backgroundImage:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%2371718a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
        backgroundPosition: 'right 8px center',
        backgroundRepeat: 'no-repeat',
      }}
      {...props}
    >
      {children}
    </select>
  ),
)
Select.displayName = 'Select'

interface FieldProps extends React.HTMLAttributes<HTMLDivElement> {
  label: string
  hint?: string
  htmlFor?: string
}

function Field({ label, hint, htmlFor, className, children, ...rest }: FieldProps) {
  return (
    <div className={cn('grid gap-1.5', className)} {...rest}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  )
}

export { Input, Textarea, Label, Select, Field, base as inputBase }
