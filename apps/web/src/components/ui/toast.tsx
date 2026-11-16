import { create } from 'zustand'
import { CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { cn } from '@/lib/utils'

export type ToastKind = 'success' | 'error' | 'info'
interface ToastItem {
  id: number
  kind: ToastKind
  message: string
  /** 长驻错误提示（含可解释原因），需手动关闭 */
  sticky?: boolean
}

interface ToastState {
  items: ToastItem[]
  push: (kind: ToastKind, message: string, sticky?: boolean) => void
  remove: (id: number) => void
}

let seq = 0
export const useToast = create<ToastState>((set, get) => ({
  items: [],
  push: (kind, message, sticky) => {
    const id = ++seq
    set((s) => ({ items: [...s.items.slice(-4), { id, kind, message, sticky }] }))
    if (!sticky) setTimeout(() => get().remove(id), 3600)
  },
  remove: (id) => set((s) => ({ items: s.items.filter((t) => t.id !== id) })),
}))

export const toast = {
  success: (msg: string) => useToast.getState().push('success', msg),
  error: (msg: string, sticky = false) => useToast.getState().push('error', msg, sticky),
  info: (msg: string) => useToast.getState().push('info', msg),
}

const icons: Record<ToastKind, typeof Info> = { success: CheckCircle2, error: XCircle, info: Info }

export function Toaster() {
  const items = useToast((s) => s.items)
  const remove = useToast((s) => s.remove)
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[100] flex flex-col items-center gap-2 px-4">
      {items.map((t) => {
        const Icon = icons[t.kind]
        return (
          <div
            key={t.id}
            role="status"
            className={cn(
              'pointer-events-auto flex max-w-xl items-start gap-2.5 rounded-xl px-4 py-2.5 text-sm shadow-panel backdrop-blur',
              t.kind === 'error'
                ? 'bg-down-bg text-down border border-down/25'
                : t.kind === 'success'
                  ? 'bg-up-bg text-up border border-up/25'
                  : 'bg-surface-3 text-ink border border-line',
            )}
          >
            <Icon size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0 break-words leading-relaxed">{t.message}</span>
            {t.sticky && (
              <button
                aria-label="关闭提示"
                className="ml-1 shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
                onClick={() => remove(t.id)}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}
