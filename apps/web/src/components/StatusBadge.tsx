import { CheckCircle2, CircleDashed, CircleX, Loader2, PauseCircle, Timer } from 'lucide-react'
import { STATUS_LABEL } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import type { RunStatus } from '@/types/api'

const MAP: Record<string, { variant: 'default' | 'neutral' | 'good' | 'warn' | 'bad'; icon: typeof Loader2 }> = {
  queued: { variant: 'neutral', icon: Timer },
  running: { variant: 'default', icon: Loader2 },
  waiting_approval: { variant: 'warn', icon: PauseCircle },
  cancelling: { variant: 'warn', icon: Loader2 },
  cancel_requested: { variant: 'warn', icon: Loader2 },
  succeeded: { variant: 'good', icon: CheckCircle2 },
  failed: { variant: 'bad', icon: CircleX },
  cancelled: { variant: 'neutral', icon: CircleX },
  stopped: { variant: 'neutral', icon: CircleDashed },
  starting: { variant: 'default', icon: Loader2 },
  stopping: { variant: 'warn', icon: Loader2 },
  unknown: { variant: 'neutral', icon: CircleDashed },
}

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const cfg = MAP[status] ?? MAP.unknown
  const Icon = cfg.icon
  return (
    <Badge variant={cfg.variant} className={className}>
      <Icon size={11} className={status === 'running' || status === 'starting' || status === 'stopping' || status === 'cancelling' ? 'animate-spin' : ''} />
      {STATUS_LABEL[status] ?? status}
    </Badge>
  )
}

export const isActiveStatus = (s: RunStatus | string) => ['queued', 'running', 'waiting_approval', 'cancelling'].includes(s)
