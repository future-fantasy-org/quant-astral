import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Boxes, CheckCircle2, ChevronRight, Copy, FileChartColumn, FlaskConical, Loader2,
  Pencil, ThumbsDown, ThumbsUp, Wrench,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { renderMarkdown } from '@/lib/markdown'
import { fmtTime } from '@/lib/format'
import type { ApprovalInfo, ChatMessage, Part } from '@/types/api'
import { toast } from '@/components/ui/toast'

export function Avatar({ role }: { role: 'user' | 'assistant' }) {
  if (role === 'user') {
    return (
      <div className="grid size-[31px] shrink-0 place-items-center rounded-[9px] bg-accent-tint text-xs font-semibold text-accent" aria-hidden>
        我
      </div>
    )
  }
  return (
    <div className="grid size-[31px] shrink-0 place-items-center rounded-[9px] border border-[#ebe4fa] bg-surface dark:border-line" aria-hidden>
      <img src="/logo.svg" alt="" className="size-[22px]" />
    </div>
  )
}

function ActivityPart({ part }: { part: Part }) {
  const steps: string[] = Array.isArray((part.data as any)?.steps)
    ? (part.data as any).steps
    : part.content
      ? part.content.split('\n').filter(Boolean)
      : []
  const running = part.status === 'running' || part.status === 'streaming'
  return (
    <details className="group mt-2 rounded-[7px] bg-surface-2 py-1.5 pl-2.5 pr-2">
      <summary className="flex cursor-pointer select-none list-none items-center gap-1.5 text-xs text-muted [&::-webkit-details-marker]:hidden">
        <ChevronRight size={13} className="transition-transform group-open:rotate-90" />
        {running ? <Loader2 size={13} className="animate-spin text-accent" /> : <CheckCircle2 size={13} className="text-up" />}
        {part.type || '执行过程'}
      </summary>
      <ul className="mt-1 grid gap-1 pb-1 pl-5">
        {steps.length === 0 && <li className="text-xs text-muted">…</li>}
        {steps.map((s, i) => (
          <li key={i} className="text-xs leading-relaxed text-muted">
            {s}
          </li>
        ))}
      </ul>
    </details>
  )
}

function ToolCallPart({ part }: { part: Part }) {
  const d = (part.data ?? {}) as { tool?: string; args?: unknown; result_summary?: string }
  return (
    <div className="mt-2.5 flex items-start gap-2 rounded-[9px] border border-[#e5dcfa] bg-[#faf8ff] px-2.5 py-2 dark:border-line dark:bg-surface-2">
      <Wrench size={13} className="mt-0.5 shrink-0 text-accent" />
      <div className="min-w-0 flex-1 text-xs">
        <span className="font-medium text-ink">{d.tool ?? '工具调用'}</span>
        {d.args != null && (
          <code className="ml-1.5 break-all text-muted">{typeof d.args === 'string' ? d.args : JSON.stringify(d.args)}</code>
        )}
        {d.result_summary && <p className="mt-0.5 leading-relaxed text-muted">→ {d.result_summary}</p>}
      </div>
    </div>
  )
}

function CardPart({ part, onOpenReport }: { part: Part; onOpenReport?: (runId: string, title: string) => void }) {
  const navigate = useNavigate()
  const d = (part.data ?? {}) as Record<string, any>
  const isStrategy = d.kind === 'strategy' || d.asset_type === 'strategy'
  const name = d.name ?? d.title ?? '结果卡'
  const link = typeof d.id === 'string' && d.id ? (isStrategy ? `/strategies/${d.id}` : `/factors/${d.id}`) : null
  return (
    <button
      className="mt-2.5 flex w-full items-center gap-2.5 rounded-[9px] border border-[#e5dcfa] bg-[#faf8ff] px-3 py-2.5 text-left transition-colors hover:bg-[#f1ebfc] dark:border-line dark:bg-surface-2 dark:hover:bg-surface-3"
      onClick={() => {
        if (link) navigate(link)
        else if (d.run_id && onOpenReport) onOpenReport(String(d.run_id), String(d.title ?? name))
      }}
      disabled={!link && !(d.run_id && onOpenReport)}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-tint text-accent">
        {isStrategy ? <Boxes size={15} /> : <FlaskConical size={15} />}
      </span>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[13px] font-semibold text-ink">{name}</b>
        <small className="block truncate text-xs text-muted">
          {d.description ?? d.summary ?? (isStrategy ? '生成的策略产物' : '生成的因子产物')}
        </small>
      </span>
      <ChevronRight size={14} className="shrink-0 text-muted" />
    </button>
  )
}

function ApprovalPart({
  part,
  runId,
  onResolved,
}: {
  part: Part
  runId: string | null
  onResolved: (decision: 'approve' | 'reject') => void
}) {
  const [busy, setBusy] = useState(false)
  const d = (part.data ?? {}) as Partial<ApprovalInfo>
  const resolved = part.status === 'approved' || part.status === 'rejected'
  const resolve = async (decision: 'approve' | 'reject') => {
    const rid = (d as any).run_id ?? runId
    if (!rid || !d.approval_id) {
      toast.error('审批信息不完整（历史会话缺 run 上下文），请在运行中处理审批')
      return
    }
    setBusy(true)
    try {
      await api.post(`/chat/runs/${rid}/strategy-create-approvals/${d.approval_id}/resolve`, { decision })
      toast.success(decision === 'approve' ? '已批准，处理中…' : '已拒绝本次操作')
      onResolved(decision)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-2.5 rounded-[9px] border border-[#e5dcfa] bg-[#faf8ff] px-3 py-2.5 dark:border-line dark:bg-surface-2">
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
        ⏳ 待审批 · {d.action ?? '创建产物'}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        对象：<b className="text-ink">{d.target ?? '—'}</b>
        {d.summary ? ` · ${d.summary}` : ''}
      </p>
      {resolved ? (
        <p className="mt-2 text-xs font-medium text-muted">{part.status === 'approved' ? '✓ 已批准' : '已拒绝'}</p>
      ) : (
        <div className="mt-2.5 flex gap-2">
          <Button size="sm" variant="default" disabled={busy} onClick={() => void resolve('approve')}>
            批准
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void resolve('reject')}>
            拒绝
          </Button>
        </div>
      )}
    </div>
  )
}

export function MessageView({
  message,
  runId,
  onApprovalResolved,
  onEditResend,
  onFeedback,
  onOpenReport,
}: {
  message: ChatMessage
  runId: string | null
  onApprovalResolved: (partId: string) => void
  onEditResend: (text: string) => void
  onFeedback: (v: 'like' | 'dislike' | null) => void
  onOpenReport?: (runId: string, title: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const user = message.role === 'user'
  const textPart = message.parts.find((p) => p.kind === 'text')
  const content = user ? message.content : textPart?.content ?? message.content
  const otherParts = user ? [] : message.parts.filter((p) => p.kind !== 'text')

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      toast.success('已复制')
    } catch {
      toast.error('复制失败')
    }
  }

  return (
    <article className={cn('group/msg flex gap-2.5', user && 'mb-5')}>
      <Avatar role={message.role} />
      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="grid gap-2 rounded-xl border border-accent/40 bg-surface p-2.5">
            <textarea
              value={draft}
              rows={4}
              onChange={(e) => setDraft(e.target.value)}
              className="w-full resize-y bg-transparent text-[13px] leading-relaxed outline-none"
              autoFocus
            />
            <p className="text-xs text-muted">重新发送会替换此消息及其后的回复，更早的对话保持不变。</p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
                取消
              </Button>
              <Button size="sm" variant="default" onClick={() => { setEditing(false); onEditResend(draft) }}>
                重新发送
              </Button>
            </div>
          </div>
        ) : (
          <div
            className={cn(
              'min-w-0 rounded-xl px-3 py-2 text-[13px] leading-relaxed',
              user ? 'w-fit max-w-full whitespace-pre-wrap bg-accent-tint text-ink' : 'border border-line bg-surface text-ink',
            )}
          >
            {user ? (
              content
            ) : (
              <>
                <div className="md">{renderMarkdown(content)}</div>
                {otherParts.map((p) => {
                  if (p.kind === 'activity') return <ActivityPart key={p.part_id} part={p} />
                  if (p.kind === 'tool_call') return <ToolCallPart key={p.part_id} part={p} />
                  if (p.kind === 'card') return <CardPart key={p.part_id} part={p} onOpenReport={onOpenReport} />
                  if (p.kind === 'approval')
                    return (
                      <ApprovalPart
                        key={p.part_id}
                        part={p}
                        runId={runId}
                        onResolved={() => onApprovalResolved(p.part_id)}
                      />
                    )
                  return null
                })}
                {message.parts
                  .filter((p) => p.kind === 'tool_call' && (p.data as any)?.run_id)
                  .map((p) => {
                    const d = (p.data ?? {}) as Record<string, any>
                    return (
                      <button
                        key={`rep-${p.part_id}`}
                        type="button"
                        className="mt-2.5 flex w-full items-center gap-2.5 rounded-[9px] border border-[#e5dcfa] bg-[#faf8ff] px-3 py-2.5 text-left transition-colors hover:bg-[#f1ebfc] dark:border-line dark:bg-surface-2 dark:hover:bg-surface-3"
                        onClick={() => onOpenReport?.(String(d.run_id), String(d.title ?? d.tool ?? '回测报告'))}
                      >
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-tint text-accent">
                          <FileChartColumn size={15} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <b className="block truncate text-[13px] font-semibold text-ink">{String(d.title ?? '回测')} · 回测报告</b>
                          <small className="block text-xs text-muted">在报告面板查看</small>
                        </span>
                        <ChevronRight size={14} className="shrink-0 text-muted" />
                      </button>
                    )
                  })}
                {message.error && (
                  <p className="mt-2 rounded-lg bg-down-bg px-2.5 py-1.5 text-xs text-down">运行出错：{message.error}</p>
                )}
              </>
            )}
          </div>
        )}

        {/* 消息操作 */}
        {!editing && (
          <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
            {user ? (
              <Button variant="ghost" size="xs" onClick={() => { setDraft(message.content); setEditing(true) }}>
                <Pencil /> 编辑
              </Button>
            ) : (
              <>
                <Button variant="ghost" size="xs" onClick={() => void copy()}>
                  <Copy /> 复制
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-pressed={message.feedback === 'like'}
                  className={cn(message.feedback === 'like' && 'bg-accent-tint text-accent-strong')}
                  onClick={() => onFeedback(message.feedback === 'like' ? null : 'like')}
                >
                  <ThumbsUp /> 赞
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-pressed={message.feedback === 'dislike'}
                  className={cn(message.feedback === 'dislike' && 'bg-accent-tint text-accent-strong')}
                  onClick={() => onFeedback(message.feedback === 'dislike' ? null : 'dislike')}
                >
                  <ThumbsDown /> 踩
                </Button>
                <span className="ml-1 text-[11px] text-muted/60">{fmtTime(message.created_at)}</span>
              </>
            )}
          </div>
        )}
      </div>
    </article>
  )
}
