import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, FileCode2, FlaskConical, Search, Sparkles, Wrench } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { connectSSE, type SSEController } from '@/lib/sse'
import { useApp } from '@/store/app'
import type { ChatMessage, ChatModels, ChatRunCreated, ChatTemplate, ConversationMessages, Page, Part, QuantSkill, StrategyRunDetail } from '@/types/api'
import { Composer, type ComposerState } from './Composer'
import { MessageView } from './MessageView'
import { ArtifactPanel } from './ArtifactPanel'
import { Badge } from '@/components/ui/badge'
import { ErrorPane, LoadingPane } from '@/components/ui/state'
import { RunReport } from '@/components/RunReport'
import { toast } from '@/components/ui/toast'

const GROUP_LABEL: Record<string, { label: string; icon: typeof Boxes }> = {
  strategy: { label: '策略模板', icon: Boxes },
  factor: { label: '因子模板', icon: FlaskConical },
  query: { label: '数据查询', icon: Search },
  skill: { label: 'QuantSkill', icon: Sparkles },
  tool: { label: '常用工具', icon: Wrench },
}

function TemplateGrid({
  templates,
  onPick,
}: {
  templates: ChatTemplate[]
  onPick: (t: ChatTemplate) => void
}) {
  const navigate = useNavigate()
  const groups = useMemo(() => {
    const map = new Map<string, ChatTemplate[]>()
    for (const t of templates) {
      if (!map.has(t.group)) map.set(t.group, [])
      map.get(t.group)!.push(t)
    }
    return [...map.entries()]
  }, [templates])

  return (
    <div className="@container mx-auto w-full max-w-3xl px-4 pb-10 pt-[7vh] sm:px-5">
      <img src="/logo.svg" alt="" className="mb-3 size-10" />
      <h1 className="text-[1.81rem] font-bold leading-[1.23] tracking-[-0.035em] text-ink">想从哪儿开始？</h1>
      <p className="mt-1.5 text-[14px] text-muted">描述一个研究想法，或从下面的模板开始。</p>
      <div className="mt-7 grid gap-6">
        {groups.map(([group, items]) => {
          const meta = GROUP_LABEL[group] ?? { label: group, icon: Boxes }
          return (
            <section key={group}>
              <h2 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-muted">
                <meta.icon size={14} className="text-accent" />
                {meta.label}
                <span className="tnum text-xs font-normal text-muted/60">{items.length}</span>
              </h2>
              <div className="grid grid-cols-1 gap-2.5 @[440px]:grid-cols-2 @[700px]:grid-cols-3">
                {items.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => onPick(t)}
                    className="group rounded-xl border border-line bg-surface p-3.5 text-left transition-all hover:-translate-y-px hover:border-accent/40 hover:shadow-panel"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="truncate text-[13px] font-semibold text-ink group-hover:text-accent-strong">{t.name}</h3>
                      {t.auto_backtest && <Badge variant="warn" className="shrink-0">自动回测</Badge>}
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted">{t.description}</p>
                  </button>
                ))}
              </div>
            </section>
          )
        })}
        <section>
          <h2 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-muted">
            <FileCode2 size={14} className="text-accent" />
            更多入口
          </h2>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            <button
              onClick={() => navigate('/skills')}
              className="group rounded-xl border border-line bg-surface p-3.5 text-left transition-all hover:-translate-y-px hover:border-accent/40 hover:shadow-panel"
            >
              <h3 className="text-[13px] font-semibold text-ink group-hover:text-accent-strong">QuantSkill</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-muted">运行可复用的研究技能，带入对话继续追问</p>
            </button>
            <button
              onClick={() => navigate('/translation')}
              className="group rounded-xl border border-line bg-surface p-3.5 text-left transition-all hover:-translate-y-px hover:border-accent/40 hover:shadow-panel"
            >
              <h3 className="text-[13px] font-semibold text-ink group-hover:text-accent-strong">策略翻译</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-muted">导入外部平台源代码并确认策略意图</p>
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}

interface RunInfo {
  runId: string
  outputMessageId: string
}

export default function WorkbenchPage() {
  const convId = useApp((s) => s.activeConversationId)
  const [messages, setMessages] = useState<ChatMessage[] | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [templates, setTemplates] = useState<ChatTemplate[]>([])
  const [skills, setSkills] = useState<QuantSkill[]>([])
  const [attachedSkills, setAttachedSkills] = useState<QuantSkill[]>([])
  const [run, setRun] = useState<RunInfo | null>(null)
  const [stopping, setStopping] = useState(false)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [artifact, setArtifact] = useState<{ strategyId?: string; factorId?: string } | null>(null)
  const [reportRun, setReportRun] = useState<{ runId: string; title: string } | null>(null)
  const [panelMode, setPanelMode] = useState<'report' | 'artifact'>('report')
  const [panelWidth, setPanelWidth] = useState(38)
  const [composerState, setComposerState] = useState<ComposerState>({
    model: 'deepseek-chat',
    reasoning_effort: 'medium',
    approval_mode: 'ask',
  })
  const sseRef = useRef<SSEController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  const scrollToBottom = useCallback((smooth = true) => {
    requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    })
  }, [])

  // 消费其他页面带入的输入预填（QuantSkill / 行情带入对话 / 策略翻译）
  const seed = useApp((s) => s.composerSeed)
  useEffect(() => {
    if (seed) useApp.getState().clearComposerSeed()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.id])

  useEffect(() => {
    api.get<ChatTemplate[]>('/chat/templates').then(setTemplates).catch(() => setTemplates([]))
    api
      .get<Page<QuantSkill>>('/quant-skills', { offset: 0, limit: 50 })
      .then((p) => setSkills(p.items))
      .catch(() => setSkills([]))
    api.get<ChatModels>('/chat/models').then((m) => {
      if (m.models?.length) setComposerState((s) => ({ ...s, model: m.models[0] }))
    }).catch(() => undefined)
  }, [])

  // 加载会话消息
  const loadMessages = useCallback(async () => {
    if (!convId) {
      setMessages([])
      return
    }
    setMessages(null)
    setLoadError(null)
    try {
      const data = await api.get<ConversationMessages>(`/chat/conversations/${convId}/messages`, { offset: 0, limit: 100 })
      setMessages(data.messages)
      // 恢复活跃产物
      for (let i = data.messages.length - 1; i >= 0; i--) {
        for (const p of data.messages[i].parts) {
          const d = (p.data ?? {}) as any
          if (p.kind === 'card' && d.id) {
            if (d.kind === 'strategy' || d.asset_type === 'strategy') setArtifact({ strategyId: d.id })
            else if (d.kind === 'factor' || d.asset_type === 'factor') setArtifact({ factorId: d.id })
            break
          }
        }
      }
      scrollToBottom(false)
    } catch (e) {
      setLoadError(e)
    }
  }, [convId, scrollToBottom])

  useEffect(() => {
    void loadMessages()
  }, [loadMessages])

  useEffect(() => {
    if (messages && messages.length) scrollToBottom(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId])

  const setPart = (messageId: string, partId: string, updater: (p: Part) => Part) => {
    if (!partId) return
    setMessages((prev) =>
      (prev ?? []).map((m) =>
        m.id === messageId
          ? { ...m, parts: m.parts.some((p) => p.part_id === partId) ? m.parts.map((p) => (p.part_id === partId ? updater(p) : p)) : [...m.parts, updater({ part_id: partId, kind: 'activity' } as Part)] }
          : m,
      ),
    )
  }

  // SSE 事件处理（handleEventRef 让流式回调永远使用最新闭包，避免 convId 旧值清空消息）
  const handleEventRef = useRef<(runInfo: RunInfo, event: string, data: any) => void>(() => undefined)
  const handleEvent = useCallback((runInfo: RunInfo, event: string, data: any) => {
    const mid = runInfo.outputMessageId
    switch (event) {
      case 'part_created': {
        const raw = data.part ?? data
        const part = { ...raw, part_id: raw.part_id ?? `local-${data.seq ?? Date.now()}` } as Part
        setMessages((prev) =>
          (prev ?? []).map((m) =>
            m.id === mid
              ? { ...m, parts: [...m.parts.filter((p) => p.part_id !== part.part_id), part] }
              : m,
          ),
        )
        break
      }
      case 'part_appended': {
        const delta = data.delta ?? data.text ?? ''
        setPart(mid, data.part_id, (p) => ({ ...p, content: (p.content ?? '') + delta }))
        scrollToBottom()
        break
      }
      case 'part_updated': {
        const patch = data.patch ?? data
        const { part_id, ...rest } = patch
        setPart(mid, data.part_id ?? part_id, (p) => ({ ...p, ...rest }))
        break
      }
      case 'tool_call': {
        const pid = data.part_id ?? `tool-${data.seq}`
        const datum = { tool: data.tool, args: data.args, result_summary: data.result_summary }
        setMessages((prev) =>
          (prev ?? []).map((m) => {
            if (m.id !== mid) return m
            const existing = m.parts.find((p) => p.part_id === pid)
            if (existing) return { ...m, parts: m.parts.map((p) => (p.part_id === pid ? { ...p, kind: 'tool_call' as const, data: datum } : p)) }
            return { ...m, parts: [...m.parts, { part_id: pid, kind: 'tool_call', data: datum } as Part] }
          }),
        )
        break
      }
      case 'approval_required': {
        // pending approval card is rendered from the part_created event that carries
        // the canonical part_id; this signal only refreshes messages if it is missing.
        setMessages((prev) => {
          const msg = (prev ?? []).find((m) => m.id === mid)
          const hasCard = msg?.parts.some((p) => p.kind === 'approval' && (p.data as any)?.approval_id === data.approval_id)
          if (!hasCard) void loadMessages()
          return prev
        })
        break
      }
      case 'run_finished': {
        if (data.run_id) setReportRun((cur) => cur ?? { runId: String(data.run_id), title: '研究任务' })
        if (data.status === 'succeeded') toast.success('本轮生成已完成')
        else if (data.status === 'failed') toast.error(data.error ? `生成失败：${data.error}` : '生成失败')
        else if (data.status === 'cancelled') toast.info('已停止生成')
        setMessages((prev) => (prev ?? []).map((m) => (m.id === mid ? { ...m, status: data.status, error: data.error ?? null } : m)))
        void loadMessages()
        setRun(null)
        setStopping(false)
        setStartedAt(null)
        useApp.getState().bumpConversations()
        break
      }
      default:
        break
    }
  }, [scrollToBottom, loadMessages])
  handleEventRef.current = handleEvent

  const send = useCallback(
    async (text: string, opts: { templateId?: string; resendMessageId?: string } = {}) => {
      if (run) return
      const userMsg: ChatMessage = {
        id: `local-user-${Date.now()}`,
        role: 'user',
        content: text,
        parts: [],
        created_at: new Date().toISOString(),
      }
      const assistantMsg: ChatMessage = {
        id: 'pending',
        role: 'assistant',
        content: '',
        parts: [],
        status: 'queued',
        created_at: new Date().toISOString(),
      }
      setMessages((prev) => [...(prev ?? []), userMsg, assistantMsg])
      setStartedAt(Date.now())
      scrollToBottom()
      try {
        const res = await api.post<ChatRunCreated>('/chat/runs', {
          conversation_id: convId ?? undefined,
          input: text,
          model: composerState.model,
          reasoning_effort: composerState.reasoning_effort,
          approval_mode: composerState.approval_mode,
          skill_ids: attachedSkills.length ? attachedSkills.map((s) => s.id) : undefined,
          template_id: opts.templateId,
        })
        setAttachedSkills([])
        if (!convId) {
          useApp.getState().setActiveConversation(res.conversation_id)
        }
        const runInfo: RunInfo = { runId: res.run_id, outputMessageId: res.output_message_id }
        setMessages((prev) =>
          (prev ?? []).map((m) => (m.id === 'pending' ? { ...m, id: res.output_message_id } : m.id === 'local-user-' + userMsg.id.slice(11) ? { ...m, id: res.input_message_id } : m)),
        )
        setRun(runInfo)
        sseRef.current?.close()
        sseRef.current = connectSSE(res.events_url.startsWith('/') ? res.events_url : `/pandaApi/agent_quant/api${res.events_url}`, {
          onEvent: (event, data) => handleEventRef.current(runInfo, event, data),
          onError: () => undefined,
        })
      } catch (e) {
        setMessages((prev) => (prev ?? []).filter((m) => m.id !== userMsg.id && m.id !== 'pending'))
        toast.error((e as Error).message, true)
      }
    },
    [convId, composerState, attachedSkills, run, handleEvent, scrollToBottom],
  )

  const stop = useCallback(async () => {
    if (!run) return
    setStopping(true)
    try {
      await api.post(`/chat/runs/${run.runId}/cancel`)
      toast.info('已请求停止，等待运行结束…')
    } catch (e) {
      toast.error((e as Error).message)
      setStopping(false)
    }
  }, [run])

  const resend = useCallback(
    async (messageId: string, text: string) => {
      try {
        const res = await api.post<ChatRunCreated>(`/chat/messages/${messageId}/resend`, {
          input: text,
          model: composerState.model,
          reasoning_effort: composerState.reasoning_effort,
          approval_mode: composerState.approval_mode,
        })
        sseRef.current?.close()
        await loadMessages()
        const runInfo: RunInfo = { runId: res.run_id, outputMessageId: res.output_message_id }
        setRun(runInfo)
        setStartedAt(Date.now())
        sseRef.current = connectSSE(res.events_url.startsWith('/') ? res.events_url : `/pandaApi/agent_quant/api${res.events_url}`, {
          onEvent: (event, data) => handleEventRef.current(runInfo, event, data),
        })
      } catch (e) {
        toast.error((e as Error).message)
      }
    },
    [composerState, handleEvent, loadMessages],
  )

  const feedback = useCallback(async (messageId: string, v: 'like' | 'dislike' | null) => {
    setMessages((prev) => (prev ?? []).map((m) => (m.id === messageId ? { ...m, feedback: v } : m)))
    try {
      await api.put(`/chat/messages/${messageId}/feedback`, { feedback: v })
    } catch {
      /* 回显已在本地切换，失败不打断 */
    }
  }, [])

  useEffect(() => () => sseRef.current?.close(), [])

  // 分割线拖动
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current || !containerRef.current) return
      const rect = containerRef.current.getBoundingClientRect()
      setPanelWidth(Math.min(70, Math.max(30, ((e.clientX - rect.left) / rect.width) * 100)))
    }
    const onUp = () => (draggingRef.current = false)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  const containerRef = useRef<HTMLDivElement>(null)

  const elapsed = startedAt ? Math.round((Date.now() - startedAt) / 1000) : null
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!run) return
    const t = setInterval(() => setTick((x) => x + 1), 1000)
    return () => clearInterval(t)
  }, [run])
  void tick

  const panelVisible = !!artifact || !!reportRun
  const effectiveMode: 'report' | 'artifact' = panelMode === 'report' && !reportRun ? 'artifact' : panelMode

  return (
    <div ref={containerRef} className={cn('grid h-full min-h-0', panelVisible ? '' : 'grid-cols-1')} style={panelVisible ? { gridTemplateColumns: `${panelWidth}fr 6px ${100 - panelWidth}fr` } : undefined}>
      {/* 对话面板 */}
      <section className="flex min-h-0 min-w-0 flex-col bg-[#fcfcfe] dark:bg-surface">
        <header className="flex items-center justify-between gap-2 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="whitespace-nowrap text-[15px] font-bold tracking-tight text-ink">对话工作台</h1>
            {panelVisible && (
              <div className="flex items-center gap-1">
                <div className="flex rounded-lg bg-surface-3/70 p-0.5">
                  <button
                    onClick={() => setPanelMode('report')}
                    disabled={!reportRun}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40',
                      effectiveMode === 'report' ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink',
                    )}
                  >
                    运行报告
                  </button>
                  <button
                    onClick={() => setPanelMode('artifact')}
                    disabled={!artifact}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40',
                      effectiveMode === 'artifact' ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink',
                    )}
                  >
                    产物
                  </button>
                </div>
                <button
                  className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-surface-3 hover:text-ink"
                  onClick={() => {
                    setArtifact(null)
                    setReportRun(null)
                  }}
                  aria-label="收起右侧面板"
                >
                  收起
                </button>
              </div>
            )}
          </div>
          {run && (
            <span className="tnum flex items-center gap-1.5 text-xs text-muted" role="status">
              <span className="inline-block size-1.5 animate-pulse rounded-full bg-accent" />
              生成中{elapsed != null ? ` · ${elapsed}s` : ''}
            </span>
          )}
        </header>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          {convId == null ? (
            templates.length > 0 ? (
              <TemplateGrid
                templates={templates}
                onPick={(t) => {
                  void send(t.prompt, { templateId: t.id })
                }}
              />
            ) : (
              <div className="mx-auto max-w-3xl px-5 pb-10 pt-[7vh]">
                <h1 className="text-[1.81rem] font-bold leading-[1.23] tracking-[-0.035em] text-ink">想从哪儿开始？</h1>
                <p className="mt-1.5 text-[14px] text-muted">直接在下方输入研究想法，例如「生成一个沪深300双均线策略并回测」。</p>
              </div>
            )
          ) : loadError ? (
            <ErrorPane error={loadError} onRetry={() => void loadMessages()} />
          ) : messages == null ? (
            <LoadingPane />
          ) : messages.length === 0 ? (
            templates.length > 0 ? (
              <TemplateGrid templates={templates} onPick={(t) => void send(t.prompt, { templateId: t.id })} />
            ) : (
              <div className="mx-auto max-w-3xl px-5 pb-10 pt-[7vh]">
                <h1 className="text-[1.81rem] font-bold leading-[1.23] tracking-[-0.035em] text-ink">想从哪儿开始？</h1>
                <p className="mt-1.5 text-[14px] text-muted">直接在下方输入研究想法。</p>
              </div>
            )
          ) : (
            <div className="px-4 pb-4 pt-2 sm:px-6">
              {messages.map((m) => (
                <MessageView
                  key={m.id}
                  message={m}
                  runId={run?.runId ?? null}
                  onOpenReport={(runId, title) => {
                    setReportRun({ runId, title })
                    setPanelMode('report')
                  }}
                  onApprovalResolved={(partId) =>
                    setMessages((prev) =>
                      (prev ?? []).map((mm) =>
                        mm.id === m.id ? { ...mm, parts: mm.parts.map((p) => (p.part_id === partId ? { ...p, status: 'approved' } : p)) } : mm,
                      ),
                    )
                  }
                  onEditResend={(text) => void resend(m.id, text)}
                  onFeedback={(v) => void feedback(m.id, v)}
                />
              ))}
            </div>
          )}
        </div>

        <Composer
          seed={seed}
          onSend={(t) => void send(t)}
          onStop={() => void stop()}
          running={!!run}
          stopping={stopping}
          state={composerState}
          onStateChange={setComposerState}
          skills={skills}
          attachedSkills={attachedSkills}
          onAttachSkill={(s) => setAttachedSkills((prev) => (prev.some((x) => x.id === s.id) ? prev : [...prev, s]))}
          onDetachSkill={(id) => setAttachedSkills((prev) => prev.filter((s) => s.id !== id))}
        />
      </section>

      {/* 分割线 + 报告/产物面板 */}
      {panelVisible && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整对话区宽度"
            tabIndex={0}
            className="mx-1 w-1 cursor-col-resize rounded-full transition-colors hover:bg-accent/30"
            onPointerDown={() => (draggingRef.current = true)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setPanelWidth((w) => Math.max(30, w - 3))
              if (e.key === 'ArrowRight') setPanelWidth((w) => Math.min(70, w + 3))
            }}
          />
          <section className="min-h-0 min-w-0 overflow-hidden rounded-panel border border-line bg-surface" aria-label="研究结果面板">
            {effectiveMode === 'report' && reportRun ? (
              <ReportPanel runId={reportRun.runId} title={reportRun.title} />
            ) : artifact ? (
              <ArtifactPanel strategyId={artifact.strategyId} factorId={artifact.factorId} />
            ) : null}
          </section>
        </>
      )}
    </div>
  )
}


/** 工作台右侧运行报告面板：加载 run 详情，运行中自动轮询 */
function ReportPanel({ runId, title }: { runId: string; title: string }) {
  const [detail, setDetail] = useState<StrategyRunDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let stop = false
    const load = async () => {
      try {
        const d = await api.get<StrategyRunDetail>(`/strategy-runs/${runId}`)
        if (!stop) {
          setDetail(d)
          setError(null)
        }
      } catch (e) {
        if (!stop) setError(e)
      }
    }
    void load()
    const t = setInterval(() => setTick((x) => x + 1), 4000)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [runId])

  const active = detail ? ['queued', 'running', 'waiting_approval', 'cancelling'].includes(detail.status) : false
  useEffect(() => {
    if (!active) return
    void (async () => {
      try {
        const d = await api.get<StrategyRunDetail>(`/strategy-runs/${runId}`)
        setDetail(d)
      } catch {
        /* 保持旧数据 */
      }
    })()
  }, [tick, active, runId])

  if (error && !detail) {
    return <ErrorPane error={error} className="h-full" />
  }
  if (!detail) {
    return <LoadingPane className="h-full" label="加载运行报告…" />
  }
  return (
    <RunReport
      title={detail.strategy_id ? title || '回测报告' : title}
      summary={detail}
      detail={detail}
      className="h-full"
    />
  )
}
