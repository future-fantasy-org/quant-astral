/*
 * 轻量 toast（原型 #toast：底部居中、深底白字、2.3s 消失）。
 * 用法：import { toast } from '@/components/ui/toast'; toast.success('已复制回复')
 */
import * as React from 'react'

export interface ToastAPI {
  (message: string): void
  success: (message: string) => void
  error: (message: string) => void
}

let push: ((message: string, tone: 'default' | 'error') => void) | null = null
let timer: number | undefined

function show(message: string, tone: 'default' | 'error') {
  push?.(message, tone)
}

export const toast: ToastAPI = Object.assign(
  (message: string) => show(message, 'default'),
  {
    success: (message: string) => show(message, 'default'),
    error: (message: string) => show(message, 'error'),
  },
)

export function Toaster() {
  const [state, setState] = React.useState<{ message: string; tone: 'default' | 'error' } | null>(null)

  React.useEffect(() => {
    push = (message, tone) => {
      setState({ message, tone })
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setState(null), 2300)
    }
    return () => {
      push = null
      window.clearTimeout(timer)
    }
  }, [])

  if (!state) return null
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-[18px] left-1/2 z-50 max-w-[90vw] -translate-x-1/2 rounded-[9px] px-[12px] py-[8px] text-white transition-opacity"
      style={{
        background: state.tone === 'error' ? 'var(--negative)' : 'var(--toast-bg)',
      }}
    >
      {state.message}
    </div>
  )
}
