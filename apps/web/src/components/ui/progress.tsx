import { cn } from '@/lib/utils'

export function Progress({ value, className, indeterminate }: { value?: number | null; className?: string; indeterminate?: boolean }) {
  if (indeterminate || value == null) {
    return (
      <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-surface-3', className)}>
        <div className="h-full w-1/3 animate-[slide_1.2s_ease-in-out_infinite] rounded-full bg-accent" style={{ animation: 'qa-slide 1.2s ease-in-out infinite' }} />
        <style>{'@keyframes qa-slide { 0%{margin-left:-35%} 100%{margin-left:105%} }'}</style>
      </div>
    )
  }
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-surface-3', className)}>
      <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(2, value))}%` }} />
    </div>
  )
}
