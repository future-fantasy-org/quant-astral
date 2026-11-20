import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/** 风格对齐 prototype/sol-6.2 .btn：34px 高、8px 圆角、paper 底、line 边、560 字重 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-[6px] rounded-lg border border-line bg-paper leading-[1.25] font-[560] no-underline transition-colors select-none disabled:opacity-55 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-accent',
  {
    variants: {
      variant: {
        default: 'hover:bg-soft',
        primary: 'border-accent bg-accent text-white hover:bg-accent-strong',
        ghost: 'border-transparent bg-transparent text-muted hover:bg-soft hover:text-ink',
        link: 'border-transparent bg-transparent text-accent hover:underline',
        danger: 'text-negative hover:bg-soft',
        outline: '',
      },
      size: {
        default: 'min-h-[34px] px-[10px] py-[6px]',
        sm: 'min-h-[27px] px-[6px] py-[2px] text-[0.76rem]',
        icon: 'h-[34px] w-[34px] px-0',
        iconSm: 'h-[26px] w-[26px] px-0',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  },
)
Button.displayName = 'Button'

export { buttonVariants }
