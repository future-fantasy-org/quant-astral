import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-accent text-white hover:bg-accent-strong',
        outline: 'border-line bg-surface text-ink hover:bg-surface-3',
        secondary: 'border-transparent bg-accent-tint text-accent-strong hover:bg-accent-tint-hover',
        ghost: 'border-transparent bg-transparent text-muted hover:bg-surface-3 hover:text-ink',
        danger: 'border-transparent bg-down-bg text-down hover:bg-down/15',
        link: 'border-transparent bg-transparent text-accent underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-8.5 px-3',
        sm: 'h-7.5 rounded-md px-2.5 text-xs',
        xs: 'h-6.5 rounded-md px-2 text-xs',
        lg: 'h-10 px-5',
        icon: 'size-8.5',
        iconSm: 'size-7 rounded-md',
      },
    },
    defaultVariants: { variant: 'outline', size: 'default' },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return <Comp ref={ref} className={cn(buttonVariants({ variant, size, className }))} {...props} />
  },
)
Button.displayName = 'Button'

export { Button, buttonVariants }
