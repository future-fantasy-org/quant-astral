/*
 * 消息 part 渲染：text（流式文本）、activity（折叠条）、approval（审批卡）、card（结果卡/产物卡）。
 * 视觉对齐 prototype/sol-6.2/desk.js renderMessage + style.css。
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { formatPercent } from '@/lib/format'
import type {
  ActivityPartData,
  ApprovalPartData,
  CardFactorData,
  CardRunResultData,
  CardSkillRunData,
  CardStrategyData,
  Part,
} from '@/types/api'
import type { ReportTarget } from './useWorkbench'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

const ACTIVITY_TONE: Record<string, { label: string; tone: 'warn' | 'accent' | 'good' | 'bad' | 'default' }> = {
  running: { label: '运行中', tone: 'accent' },
  streaming: { label: '进行中', tone: 'accent' },
  done: { label: '已完成', tone: 'good' },
  failed: { label: '失败', tone: 'bad' },
}

function argsSummary(args: Record<string, unknown> | undefined): string {
  if (!args) return ''
  const entries = Object.entries(args).slice(0, 4)
  const text = entries
    .map(([k, v]) => {
      const value = typeof v === 'string' ? v : JSON.stringify(v)
      return `${k}=${value.length > 40 ? `${value.slice(0, 40)}…` : value}`
    })
    .join(' · ')
  return text.slice(0, 160)
}

/** 活动折叠条：soft 底、7px 圆角、5px 8px 内距、上边距 9px、0.83rem */
export function ActivityPart({ part }: { part: Part }) {
  const [open, setOpen] = useState(false)
  const data = (part.data ?? {}) as Partial<ActivityPartData>
  const status = ACTIVITY_TONE[part.status] ?? { label: part.status, tone: 'default' as const }
  const tool = data.tool ?? part.type.replace(/^activity\//, '')
  return (
    <details
      className="msg-activity mt-[9px] rounded-[7px] bg-soft px-[8px] py-[5px] text-[0.83rem]"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="flex cursor-pointer flex-wrap items-center gap-[6px]">
        <Badge tone={status.tone}>{status.label}</Badge>
        <b className="font-semibold">{tool}</b>
        {data.args ? <span className="text-muted">{argsSummary(data.args)}</span> : null}
      </summary>
      {data.result_summary ? <p className="mt-1 text-muted">{data.result_summary}</p> : null}
      {!data.result_summary && part.status === 'running' ? <p className="mt-1 text-muted">执行中…</p> : null}
    </details>
  )
}

const APPROVAL_STATUS: Record<string, { label: string; tone: 'warn' | 'good' | 'bad' | 'default' }> = {
  pending: { label: '待确认', tone: 'warn' },
  approved: { label: '已批准', tone: 'good' },
  rejected: { label: '已拒绝', tone: 'default' },
}

/** 审批卡：对象摘要 + 批准/拒绝（点击即时置态 + toast，走 data.run_id） */
export function ApprovalPart({
  part,
  onResolve,
  disabled,
}: {
  part: Part
  onResolve: (approval: ApprovalPartData, decision: 'approve' | 'reject') => void
  disabled?: boolean
}) {
  const data = (part.data ?? {}) as unknown as ApprovalPartData
  const status = APPROVAL_STATUS[part.status] ?? { label: part.status, tone: 'default' as const }
  const title =
    data.action === 'strategy_create'
      ? '创建策略'
      : data.action === 'run_backtest'
        ? '发起回测'
        : data.action === 'run_factor_analysis'
          ? '发起因子分析'
          : (data.action ?? '操作确认')
  return (
    <div className="approval mt-2.5 rounded-[9px] border border-[var(--artifact-border)] bg-[var(--artifact-bg)] px-[10px] py-[9px]">
      <div className="flex flex-wrap items-center gap-2">
        <b>{title}</b>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <p className="mt-1 mb-2 text-[0.85rem] text-muted">{data.summary}</p>
      {part.status === 'pending' ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" disabled={disabled} onClick={() => onResolve(data, 'approve')}>
            <Icon name="check" size={13} />
            批准
          </Button>
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onResolve(data, 'reject')}>
            拒绝
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** card/strategy、card/factor 产物卡：#faf8ff 底 #e5dcfa 边 9px 圆角、9px 10px 内距、图标块 #eee7fa */
function AssetCard({ data, kind }: { data: CardStrategyData | CardFactorData; kind: 'strategy' | 'factor' }) {
  const navigate = useNavigate()
  return (
    <button
      type="button"
      className="artifact mt-2.5 flex w-full cursor-pointer items-center gap-[9px] rounded-[9px] border border-[var(--artifact-border)] bg-[var(--artifact-bg)] px-[10px] py-[9px] text-left hover:bg-[var(--artifact-hover)]"
      onClick={() => navigate(data.entry ?? (kind === 'strategy' ? `/strategies/${data.id}` : `/factors/${data.id}`))}
    >
      <span className="inline-flex rounded-[7px] bg-[#eee7fa] p-2 text-accent">
        <Icon name={kind === 'strategy' ? 'layers' : 'bars'} size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <b className="block truncate">{data.name}</b>
        <small className="block text-muted">
          {kind === 'strategy' ? '策略' : '因子'} · {data.market}
        </small>
      </span>
      <Icon name="right" size={15} className="text-muted" />
    </button>
  )
}

/** card/run_result 报告卡：点击打开右栏报告 */
function RunResultCard({
  data,
  onOpen,
}: {
  data: CardRunResultData
  onOpen: (target: ReportTarget) => void
}) {
  const label = data.run_type === 'factor_analysis' ? '因子分析报告' : '回测报告'
  const m = data.metrics
  const status = data.status === 'succeeded' || data.status === 'done' ? 'good' : data.status === 'failed' ? 'bad' : 'accent'
  return (
    <div className="mt-2.5 rounded-[9px] border border-[var(--artifact-border)] bg-[var(--artifact-bg)] px-[10px] py-[9px]">
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-[9px] text-left"
        onClick={() =>
          onOpen({
            runId: data.run_id,
            title: label,
            kind: data.run_type ?? 'backtest',
          })
        }
      >
        <span className="inline-flex rounded-[7px] bg-[#eee7fa] p-2 text-accent">
          <Icon name="file" size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <b className="block truncate">{label}</b>
          <small className="block text-muted tnum">run {data.run_id}</small>
        </span>
        <Badge tone={status}>{data.status === 'succeeded' ? '已完成' : (data.status ?? '运行中')}</Badge>
        <Icon name="right" size={15} className="text-muted" />
      </button>
      {m ? (
        <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
          <div>
            <p className="text-muted">累计收益</p>
            <p className="tnum font-semibold">{formatPercent(m.total_return as number | null)}</p>
          </div>
          <div>
            <p className="text-muted">年化收益</p>
            <p className="tnum font-semibold">{formatPercent(m.annual_return as number | null)}</p>
          </div>
          <div>
            <p className="text-muted">夏普</p>
            <p className="tnum font-semibold">
              {m.sharpe == null ? '—' : (m.sharpe as number).toFixed(2)}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** card/skill_run 技能结果卡 */
function SkillRunCard({ data }: { data: CardSkillRunData }) {
  return (
    <div className="mt-2.5 rounded-[9px] border border-[var(--artifact-border)] bg-[var(--artifact-bg)] px-[10px] py-[9px]">
      <div className="flex items-center gap-2">
        <Icon name="spark" size={15} className="text-accent" />
        <b>{data.skill_id}</b>
      </div>
      {data.summary ? <p className="mt-1 text-[0.85rem] text-muted">{data.summary}</p> : null}
    </div>
  )
}

/** card 结果卡总入口 */
export function CardPart({ part, onOpenReport }: { part: Part; onOpenReport: (t: ReportTarget) => void }) {
  const data = part.data as unknown
  if (part.type === 'card/strategy' && data) {
    return <AssetCard data={data as CardStrategyData} kind="strategy" />
  }
  if (part.type === 'card/factor' && data) {
    return <AssetCard data={data as CardFactorData} kind="factor" />
  }
  if (part.type === 'card/run_result' && data) {
    return <RunResultCard data={data as CardRunResultData} onOpen={onOpenReport} />
  }
  if (part.type === 'card/skill_run' && data) {
    return <SkillRunCard data={data as CardSkillRunData} />
  }
  return null
}

/** 文本 part：按空行分段（原型 .message-text p+p 上边距 8px） */
export function TextPart({ content, className }: { content: string; className?: string }) {
  if (!content) return null
  return (
    <div className={cn('leading-[1.7] [&>p+p]:mt-[8px]', className)}>
      {content.split(/\n{2,}/).map((para, i) => (
        <p key={i} className="whitespace-pre-wrap">
          {para}
        </p>
      ))}
    </div>
  )
}
