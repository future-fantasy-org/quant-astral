import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiDownload, apiRequest, subscribeSSE } from '@/lib/api'
import { cn, fmtPct, fmtTime, highlightPython, signColor } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { BrandLogo, Icon } from '@/components/ui/icons'
import { MarkdownView } from '@/components/ui/MarkdownView'
import { Badge, Button, Card, EmptyState, Input, KpiStrip, Progress, StatusBadge, Textarea } from '@/components/ui/primitives'
import {
  Dialog,
  DialogContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui/overlays'
import { EquityChart } from '@/components/charts/Charts'
import type { ChatMessage, ChatTemplate, ModelInfo, QuantSkill, StrategyDetail, StrategyRunDetail } from '@/types/api'

export function WorkbenchPage() {
  const navigate = useNavigate()
  const { activeConvId, setActiveConvId, conversations, fetchConversations, fetchGlobalStatus, pushToast, prefillPrompt, setPrefillPrompt } = useAppStore()

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [templates, setTemplates] = useState<ChatTemplate[]>([])
  const [skills, setSkills] = useState<QuantSkill[]>([])
  const [models, setModels] = useState<ModelInfo[]>([])
  const [tplGroup, setTplGroup] = useState<string>('全部')

  // Composer state
  const [draft, setDraft] = useState('')
  const [selectedModel, setSelectedModel] = useState('agnes-3.0-flash')
  const [reasoning, setReasoning] = useState<'low' | 'medium' | 'high'>('high')
  const [approvalMode, setApprovalMode] = useState<'ask' | 'auto'>('ask')
  const [attachedSkills, setAttachedSkills] = useState<QuantSkill[]>([])
  const [slashQuery, setSlashQuery] = useState<string | null>(null)
  const [runningRunId, setRunningRunId] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const sseCancelRef = useRef<(() => void) | null>(null)
  const attachedRunRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Edit & Resend
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState('')

  // Artifact Panel
  const [artifactOpen, setArtifactOpen] = useState(false)
  const [artifactWidth, setArtifactWidth] = useState(460)
  const [artifactStrat, setArtifactStrat] = useState<StrategyDetail | null>(null)
  const [artifactRun, setArtifactRun] = useState<StrategyRunDetail | null>(null)

  useEffect(() => {
    if (prefillPrompt) {
      setDraft(prefillPrompt)
      setPrefillPrompt(null)
    }
  }, [prefillPrompt, setPrefillPrompt])

  const startArtifactResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = artifactWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(340, Math.min(680, startW + (startX - ev.clientX)))
      setArtifactWidth(next)
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Modals: Translate & Skill Center
  const [translateOpen, setTranslateOpen] = useState(false)
  const [trPlatform, setTrPlatform] = useState<'auto' | 'tbqy' | 'vnpy' | 'mt5'>('auto')
  const [trCode, setTrCode] = useState(
    `# 外部平台策略示例\ndef initialize(context):\n    set_benchmark('000300.XSHG')\n    run_monthly(rebalance, 1)\n\ndef rebalance(context):\n    # 选取沪深300动量前30标的等权配置\n    pass`
  )
  const [skillCenterOpen, setSkillCenterOpen] = useState(false)
  const [skillSearch, setSkillSearch] = useState('')

  useEffect(() => {
    apiRequest<{ items?: ChatTemplate[]; groups?: any } | ChatTemplate[]>('/chat/templates')
      .then((res) => {
        if (Array.isArray(res)) setTemplates(res)
        else if (Array.isArray(res?.items)) setTemplates(res.items)
      })
      .catch(() => {})
    apiRequest<{ items: QuantSkill[] }>('/quant-skills?limit=50')
      .then((res) => setSkills(res.items || []))
      .catch(() => {})
    apiRequest<ModelInfo[] | { models?: ModelInfo[] | string[]; default_model?: string }>('/chat/models')
      .then((res) => {
        const rawList = Array.isArray(res) ? res : res?.models || []
        const list: ModelInfo[] = rawList.map((m: any) =>
          typeof m === 'string'
            ? { id: m, name: m, reasoning_efforts: ['low', 'medium', 'high'] }
            : {
                id: m.id,
                name: m.name || m.id,
                provider: m.provider,
                reasoning_efforts: m.reasoning_efforts?.length ? m.reasoning_efforts : ['low', 'medium', 'high'],
                cost_per_call: m.cost_per_call,
                access_level: m.access_level,
                is_default: m.is_default,
                description: m.description,
              }
        )
        if (list.length) {
          setModels(list)
          const def =
            list.find((m) => m.is_default) ||
            (!Array.isArray(res) && res?.default_model ? list.find((m) => m.id === res.default_model) : undefined) ||
            list[0]
          setSelectedModel((prev) => (list.some((m) => m.id === prev) ? prev : def.id))
        }
      })
      .catch(() => {})
  }, [])

  const loadMessages = useCallback(async (convId: string) => {
    try {
      const res = await apiRequest<{ messages: ChatMessage[]; active_runs?: { run_id: string; status: string }[] }>(
        `/chat/conversations/${convId}/messages?limit=100`
      )
      setMessages(res.messages || [])
      const active = res.active_runs?.find((r) => r.status === 'running' || r.status === 'queued')
      if (active) setRunningRunId(active.run_id)
      else setRunningRunId(null)
      return active?.run_id || null
    } catch {
      return null
    }
  }, [])

  const attachSSEForRun = useCallback(
    (runId: string, convId: string) => {
      if (attachedRunRef.current === runId) return
      sseCancelRef.current?.()
      attachedRunRef.current = runId
      setRunningRunId(runId)
      setStopping(false)
      sseCancelRef.current = subscribeSSE(
        `/chat/runs/${runId}/events`,
        (evtType, data) => {
          if (
            evtType === 'part_created' ||
            evtType === 'part_appended' ||
            evtType === 'part_updated' ||
            evtType === 'tool_call' ||
            evtType === 'approval_required'
          ) {
            loadMessages(convId)
          }
          if (evtType === 'run_finished' || data?.type === 'run_finished') {
            attachedRunRef.current = null
            setRunningRunId(null)
            setStopping(false)
            loadMessages(convId)
            fetchConversations()
            fetchGlobalStatus()
          }
        },
        () => {
          attachedRunRef.current = null
          setRunningRunId(null)
          setStopping(false)
          loadMessages(convId)
        }
      )
    },
    [loadMessages, fetchConversations, fetchGlobalStatus]
  )

  useEffect(() => {
    sseCancelRef.current?.()
    attachedRunRef.current = null
    if (!activeConvId) {
      setMessages([])
      setRunningRunId(null)
      setArtifactOpen(false)
      return
    }
    loadMessages(activeConvId).then((activeRunId) => {
      if (activeRunId) {
        attachSSEForRun(activeRunId, activeConvId)
      }
    })
  }, [activeConvId, loadMessages, attachSSEForRun])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages.length])

  const openStrategyArtifact = async (strategyId: string, runId?: string) => {
    try {
      const s = await apiRequest<StrategyDetail>(`/strategy/${strategyId}`)
      setArtifactStrat(s)
      setArtifactOpen(true)
      if (runId) {
        const r = await apiRequest<StrategyRunDetail>(`/strategy-runs/${runId}`).catch(() => null)
        setArtifactRun(r)
      } else {
        const runs = await apiRequest<{ items: { id: string }[] }>(`/strategy/runs/${strategyId}?limit=1`).catch(() => ({ items: [] }))
        if (runs.items?.[0]?.id) {
          const r = await apiRequest<StrategyRunDetail>(`/strategy-runs/${runs.items[0].id}`).catch(() => null)
          setArtifactRun(r)
        } else {
          setArtifactRun(null)
        }
      }
    } catch {}
  }

  const handleSend = async (overrideText?: string, extra?: { template_id?: string }) => {
    const text = (overrideText ?? draft).trim()
    if (!text || runningRunId) return
    setDraft('')
    setSlashQuery(null)
    const skillIds = attachedSkills.map((s) => s.id)
    setAttachedSkills([])

    try {
      const res = await apiRequest<{ conversation_id: string; run_id: string }>('/chat/runs', {
        method: 'POST',
        body: {
          conversation_id: activeConvId || undefined,
          input: text,
          model: selectedModel,
          reasoning_effort: reasoning,
          approval_mode: approvalMode,
          active_strategy_id: artifactOpen && artifactStrat?.id ? artifactStrat.id : undefined,
          skill_ids: skillIds.length ? skillIds : undefined,
          template_id: extra?.template_id,
        },
      })
      const convId = res.conversation_id
      setActiveConvId(convId)
      await fetchConversations()
      await loadMessages(convId)
      attachSSEForRun(res.run_id, convId)
    } catch (err: any) {
      pushToast({ title: '发送失败', description: err.message, variant: 'error' })
    }
  }

  const handleStop = async () => {
    if (!runningRunId) return
    setStopping(true)
    try {
      await apiRequest(`/chat/runs/${runningRunId}/cancel`, { method: 'POST' })
      sseCancelRef.current?.()
      attachedRunRef.current = null
      setRunningRunId(null)
      setStopping(false)
      if (activeConvId) loadMessages(activeConvId)
      pushToast({ title: '已停止对话生成', description: '后台独立的回测/仿真任务不受影响' })
    } catch (err: any) {
      setStopping(false)
      pushToast({ title: '停止失败', description: err.message, variant: 'error' })
    }
  }

  const handleFeedback = async (msg: ChatMessage, val: 'like' | 'dislike') => {
    const next = msg.feedback === val ? null : val
    try {
      await apiRequest(`/chat/messages/${msg.id}/feedback`, { method: 'PUT', body: { feedback: next } })
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, feedback: next } : m)))
    } catch {}
  }

  const handleResend = async (msgId: string) => {
    if (!editingText.trim() || !activeConvId) return
    try {
      const res = await apiRequest<{ run_id: string }>(`/chat/messages/${msgId}/resend`, {
        method: 'POST',
        body: {
          input: editingText.trim(),
          model: selectedModel,
          reasoning_effort: reasoning,
          approval_mode: approvalMode,
          active_strategy_id: artifactOpen && artifactStrat?.id ? artifactStrat.id : undefined,
        },
      })
      setEditingMsgId(null)
      await loadMessages(activeConvId)
      attachSSEForRun(res.run_id, activeConvId)
    } catch (err: any) {
      pushToast({ title: '重发失败', description: err.message, variant: 'error' })
    }
  }

  const handleApproval = async (runId: string, approvalId: string, decision: 'approve' | 'reject') => {
    try {
      await apiRequest(`/chat/runs/${runId}/strategy-create-approvals/${approvalId}/resolve`, {
        method: 'POST',
        body: { decision },
      })
      pushToast({ title: decision === 'approve' ? '已批准执行' : '已拒绝该操作', variant: decision === 'approve' ? 'success' : 'default' })
      if (activeConvId) {
        await loadMessages(activeConvId)
        attachSSEForRun(runId, activeConvId)
      }
    } catch (err: any) {
      pushToast({ title: '审批处理失败', description: err.message, variant: 'error' })
    }
  }

  const handleTranslate = async () => {
    if (!trCode.trim()) return
    try {
      const res = await apiRequest<{ conversation_id: string; run_id: string }>('/chat/translate', {
        method: 'POST',
        body: { source_platform: trPlatform, code: trCode.trim() },
      })
      setTranslateOpen(false)
      setActiveConvId(res.conversation_id)
      await fetchConversations()
      await loadMessages(res.conversation_id)
      attachSSEForRun(res.run_id, res.conversation_id)
      pushToast({ title: '已发起外部策略转写', variant: 'success' })
    } catch (err: any) {
      pushToast({ title: '转写失败', description: err.message, variant: 'error' })
    }
  }

  const activeConv = conversations.find((c) => c.id === activeConvId)
  const isEmpty = !activeConvId || messages.length === 0
  const groups = ['全部', ...Array.from(new Set(templates.map((t) => t.group)))]
  const visibleTemplates = tplGroup === '全部' ? templates : templates.filter((t) => t.group === tplGroup)
  const slashMatches =
    slashQuery !== null
      ? skills.filter((s) => (s.name + s.id + s.description).toLowerCase().includes(slashQuery.toLowerCase()))
      : []

  const reasoningLabel = reasoning === 'high' ? '深度思考' : reasoning === 'medium' ? '标准推理' : '极速响应'

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* Main Chat Column */}
      <div className="flex flex-1 min-w-0 flex-col min-h-0 overflow-hidden bg-background">
        {/* Top Bar */}
        <header className="flex h-11 md:h-13 items-center justify-between gap-2 border-b border-border px-3.5 md:px-5 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <h1 className="text-[0.875rem] md:text-[0.9375rem] font-semibold tracking-tight truncate">
              {activeConv?.title || '对话工作台'}
            </h1>
            {activeConv?.pinned && <Badge variant="brass" className="shrink-0">已置顶</Badge>}
            {runningRunId && (
              <Badge variant="accent" className="shrink-0">
                <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
                推理中
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <Button variant="secondary" size="xs" onClick={() => setTranslateOpen(true)} title="外部策略转写">
              <Icon name="repeat" size={12} /> {!artifactOpen && <><span className="hidden sm:inline">策略</span>转写</>}
            </Button>
            <Button variant="secondary" size="xs" onClick={() => setSkillCenterOpen(true)} title="QuantSkill 中心">
              <Icon name="cube" size={12} /> {!artifactOpen && <><span className="hidden sm:inline">Quant</span>Skill</>}
            </Button>
            {artifactStrat && (
              <Button variant={artifactOpen ? 'soft' : 'secondary'} size="xs" onClick={() => setArtifactOpen(!artifactOpen)}>
                <Icon name="panelRight" size={13} /> {artifactOpen ? '收起产物' : '展开产物'}
              </Button>
            )}
          </div>
        </header>

        {/* Body: Empty Templates OR Active Stream */}
        {isEmpty ? (
          <div className="flex-1 overflow-y-auto px-4 py-5 md:px-7 md:py-9">
            <div className="mx-auto max-w-[900px]">
              <div className="mb-5 md:mb-6">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.12em] uppercase text-primary mb-2">
                  <Icon name="sparkles" size={13} /> QuantAstral Research Observatory
                </div>
                <h2 className="text-[22px] sm:text-[26px] md:text-[30px] font-medium tracking-tight leading-tight" style={{ fontFamily: 'var(--font-display)' }}>
                  想从哪儿开始？
                </h2>
                <p className="text-[13px] sm:text-[13.5px] text-muted-foreground mt-1.5">
                  用自然语言描述股票、期货或 ETF 量化研究想法，选择下方模板快速启动，或输入{' '}
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/</code> 调用标准化 QuantSkill。
                </p>
              </div>

              {groups.length > 1 && (
                <div className="flex items-center gap-2 overflow-x-auto scrollbar-none pb-1 sm:flex-wrap mb-4 sm:mb-5">
                  {groups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setTplGroup(g)}
                      className={cn(
                        'h-8 px-3.5 rounded-lg border text-xs font-medium transition-all cursor-pointer shrink-0 whitespace-nowrap',
                        tplGroup === g
                          ? 'bg-primary text-primary-foreground border-primary shadow-2xs'
                          : 'bg-card text-muted-foreground border-border hover:border-primary/40 hover:text-foreground'
                      )}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {visibleTemplates.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleSend(t.prompt, { template_id: t.id })}
                    className="group text-left rounded-xl border border-border bg-card p-3.5 sm:p-4 flex flex-col gap-2 shadow-2xs transition-all hover:border-primary/45 hover:shadow-sm hover:-translate-y-0.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant={t.group.includes('Skill') ? 'brass' : t.market === 'futures' ? 'brass' : 'accent'}>
                        {t.group}
                      </Badge>
                      {t.auto_backtest && (
                        <Badge variant="ok">
                          <Icon name="play" size={9} /> 自动回测
                        </Badge>
                      )}
                    </div>
                    <div className="text-[13.5px] font-semibold text-foreground">{t.name}</div>
                    <div className="text-xs text-muted-foreground leading-relaxed line-clamp-2">{t.description}</div>
                    <div className="mt-auto pt-2 flex items-center justify-between text-[11px] text-muted-foreground group-hover:text-primary">
                      <span>点击带入研究上下文</span>
                      <Icon name="arrowRight" size={12} />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 sm:px-6 pt-3.5 sm:pt-5 pb-4 sm:pb-8 min-h-0">
            <div className="mx-auto max-w-[820px] flex flex-col gap-4 sm:gap-5">
              {messages.map((m) =>
                m.role === 'user' ? (
                  <div key={m.id} className="flex gap-2 sm:gap-3 items-start">
                    <div className="h-7 w-7 sm:h-7.5 sm:w-7.5 rounded-full bg-accent border border-primary/25 text-primary flex items-center justify-center shrink-0 mt-0.5">
                      <Icon name="user" size={14} />
                    </div>
                    <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                      {editingMsgId === m.id ? (
                        <Card className="p-3.5 flex flex-col gap-2.5">
                          <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-1.5 text-xs text-warn">
                            重新发送将替换此消息之后的当前分支回复，较早消息保留。
                          </div>
                          <Textarea value={editingText} onChange={(e) => setEditingText(e.target.value)} rows={3} />
                          <div className="flex justify-end gap-2">
                            <Button variant="secondary" size="xs" onClick={() => setEditingMsgId(null)}>
                              取消
                            </Button>
                            <Button size="xs" onClick={() => handleResend(m.id)}>
                              <Icon name="send" size={11} /> 重新发送
                            </Button>
                          </div>
                        </Card>
                      ) : (
                        <>
                          <div className="rounded-2xl border border-primary/20 bg-accent px-3.5 py-2.5 sm:px-4 sm:py-3 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words">
                            {m.content}
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-muted-foreground px-1">
                            <span className="font-mono">{fmtTime(m.created_at)}</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMsgId(m.id)
                                  setEditingText(m.content)
                                }}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground cursor-pointer"
                              >
                                <Icon name="edit" size={11} /> 编辑
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(m.content).catch(() => {})
                                  pushToast({ title: '已复制', variant: 'success' })
                                }}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground cursor-pointer"
                              >
                                <Icon name="copy" size={11} /> 复制
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <div key={m.id} className="flex gap-2 sm:gap-3 items-start">
                    <div className="h-7 w-7 sm:h-7.5 sm:w-7.5 rounded-full bg-card border border-border shadow-2xs flex items-center justify-center shrink-0 mt-0.5">
                      <BrandLogo size={19} />
                    </div>
                    <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                      <Card className="p-3 sm:p-4 flex flex-col gap-3">
                        {/* Tool / Activity Trace */}
                        {m.parts && m.parts.filter((p) => p.kind === 'activity').length > 0 && (
                          <details className="rounded-lg border border-border bg-card-subtle overflow-hidden">
                            <summary className="px-3 py-2 text-xs text-muted-foreground cursor-pointer flex items-center justify-between hover:bg-foreground/[0.03]">
                              <span className="inline-flex items-center gap-1.5">
                                <Icon name="checkCircle" size={13} className="text-ok" />
                                执行过程 · {m.parts.filter((p) => p.kind === 'activity').length} 步工具调用
                              </span>
                            </summary>
                            <div className="px-3 py-2 border-t border-border flex flex-col gap-1.5 text-xs">
                              {m.parts
                                .filter((p) => p.kind === 'activity')
                                .map((p) => (
                                  <div key={p.part_id} className="flex items-start gap-2">
                                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-primary shrink-0">
                                      {p.data?.tool || p.type || 'step'}
                                    </code>
                                    <span className="text-muted-foreground">{p.content || p.data?.result_summary}</span>
                                  </div>
                                ))}
                            </div>
                          </details>
                        )}

                        {/* Main Text & Status/Error Feedback */}
                        {m.content ? (
                          <MarkdownView content={m.content} />
                        ) : m.status === 'running' || m.status === 'pending' ? (
                          <div className="text-[13.5px] leading-[1.65] text-muted-foreground">正在思考与调用量化研究引擎...</div>
                        ) : null}

                        {(m.status === 'failed' || m.status === 'cancelled' || (m.error && !m.content)) && (
                          <div className="rounded-lg border border-err/25 bg-err-soft px-3 py-2 text-xs text-err flex items-start gap-2">
                            <Icon name="alertCircle" size={14} className="shrink-0 mt-0.5" />
                            <span>{m.error || (m.status === 'cancelled' ? '运行已取消' : '模型调用未完成，请重试')}</span>
                          </div>
                        )}

                        {(m.status === 'running' || m.status === 'pending') && <Progress value={58} />}

                        {/* Structured Cards & Approvals */}
                        {m.parts
                          ?.filter((p) => p.kind === 'card' || p.kind === 'approval')
                          .map((p) => {
                            if (p.kind === 'approval') {
                              const apRunId = p.data?.run_id || runningRunId || ''
                              const apId = p.data?.approval_id || p.part_id
                              const resolved = p.status === 'approved' || p.status === 'rejected'
                              return (
                                <div key={p.part_id} className="rounded-xl border border-primary/35 bg-card overflow-hidden shadow-xs">
                                  <div className="px-3.5 sm:px-4 py-2.5 bg-accent border-b border-border flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold flex items-center gap-1.5 text-primary">
                                      <Icon name="shield" size={14} /> 待用户审批操作
                                    </span>
                                    <Badge variant={resolved ? (p.status === 'approved' ? 'ok' : 'neutral') : 'warn'} className="shrink-0">
                                      {p.status === 'approved' ? '已批准' : p.status === 'rejected' ? '已拒绝' : '等待确认'}
                                    </Badge>
                                  </div>
                                  <div className="p-3.5 sm:p-4 text-xs text-muted-foreground leading-relaxed flex flex-col gap-2.5">
                                    <div>
                                      <div className="font-medium text-foreground mb-1">{p.data?.action || '策略草稿入库与回测确认'}</div>
                                      <div>{p.data?.summary || p.content}</div>
                                    </div>
                                    {p.data?.code_preview && (
                                      <details className="rounded-lg border border-border bg-card-subtle overflow-hidden">
                                        <summary className="px-3 py-1.5 text-[11.5px] font-medium text-foreground cursor-pointer hover:bg-foreground/[0.03]">
                                          预览待写入代码
                                        </summary>
                                        <pre
                                          className="p-3 text-[11.5px] leading-relaxed font-mono overflow-x-auto max-h-64 border-t border-border bg-[var(--code-bg)]"
                                          dangerouslySetInnerHTML={{ __html: highlightPython(String(p.data.code_preview)) }}
                                        />
                                      </details>
                                    )}
                                  </div>
                                  {!resolved && (
                                    <div className="px-4 py-2.5 bg-card-subtle border-t border-border flex justify-end gap-2">
                                      <Button variant="secondary" size="xs" onClick={() => handleApproval(apRunId, apId, 'reject')}>
                                        拒绝
                                      </Button>
                                      <Button size="xs" onClick={() => handleApproval(apRunId, apId, 'approve')}>
                                        <Icon name="check" size={12} /> 批准并执行
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              )
                            }
                            const stratId = p.data?.strategy_id || (p.data?.asset_type === 'strategy' ? p.data?.id : undefined)
                            const facId = p.data?.factor_id || (p.data?.asset_type === 'factor' ? p.data?.id : undefined)
                            const rId = p.data?.run_id
                            const isSkillCard = p.type === 'card/skill_run' || !!p.data?.skill_id
                            const isRunCard = p.type === 'card/run_result' || !!p.data?.run_type
                            const skillObj = isSkillCard ? skills.find((s) => s.id === p.data?.skill_id) : undefined
                            const cardTitle =
                              p.data?.title ||
                              p.data?.name ||
                              (isSkillCard
                                ? `QuantSkill · ${skillObj?.name || p.data?.skill_id}`
                                : isRunCard
                                  ? p.data?.run_type === 'factor_analysis'
                                    ? '因子分析运行结果'
                                    : '策略回测运行结果'
                                  : '研究产物')
                            const cardStatus = p.data?.status || p.data?.skill_run?.status
                            const reportArtifact = p.data?.skill_run?.artifacts?.find((a: any) => a.path === 'report.md')
                            return (
                              <div key={p.part_id} className="rounded-xl border border-border bg-card-subtle p-3.5 flex flex-col gap-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[13px] font-semibold">{cardTitle}</span>
                                  {cardStatus && <StatusBadge status={cardStatus} />}
                                </div>
                                {(p.content || p.data?.summary) && (
                                  <div className="text-xs text-muted-foreground leading-relaxed">{p.content || p.data?.summary}</div>
                                )}
                                {isRunCard && p.data?.metrics && (
                                  <div className="grid grid-cols-3 gap-1.5 sm:gap-2 rounded-lg border border-border bg-card px-2.5 sm:px-3 py-2 text-xs font-mono tabular-nums">
                                    <div>
                                      <span className="text-[10.5px] text-muted-foreground font-sans block">累计收益</span>
                                      <span className={cn('font-semibold', signColor(p.data.metrics.total_return))}>
                                        {fmtPct(p.data.metrics.total_return, 2, true)}
                                      </span>
                                    </div>
                                    <div>
                                      <span className="text-[10.5px] text-muted-foreground font-sans block">最大回撤</span>
                                      <span className="font-semibold text-neg">{fmtPct(p.data.metrics.max_drawdown, 2, true, false)}</span>
                                    </div>
                                    <div>
                                      <span className="text-[10.5px] text-muted-foreground font-sans block">交易笔数</span>
                                      <span className="font-semibold">{p.data.metrics.trade_count ?? '—'}</span>
                                    </div>
                                  </div>
                                )}
                                {isSkillCard && p.data?.skill_run?.stdout && (
                                  <details className="rounded-lg border border-border bg-card overflow-hidden">
                                    <summary className="px-3 py-1.5 text-[11.5px] text-muted-foreground cursor-pointer hover:text-foreground">
                                      查看技能输出数据
                                    </summary>
                                    <pre className="p-2.5 text-[11px] font-mono overflow-x-auto max-h-44 border-t border-border bg-[var(--code-bg)]">
                                      {String(p.data.skill_run.stdout).trim()}
                                    </pre>
                                  </details>
                                )}
                                <div className="flex flex-wrap gap-2">
                                  {stratId && (
                                    <>
                                      <Button variant="soft" size="xs" onClick={() => openStrategyArtifact(stratId, rId)}>
                                        <Icon name="panelRight" size={12} /> 在右侧展开产物
                                      </Button>
                                      <Button variant="secondary" size="xs" onClick={() => navigate(`/strategies/${stratId}`)}>
                                        <Icon name="code" size={12} /> 进入策略详情
                                      </Button>
                                    </>
                                  )}
                                  {facId && (
                                    <Button variant="soft" size="xs" onClick={() => navigate(`/factors/${facId}`)}>
                                      <Icon name="barChart" size={12} /> 查看因子分析报告
                                    </Button>
                                  )}
                                  {rId && (
                                    <Button variant="ghost" size="xs" onClick={() => navigate(`/history?run_id=${rId}`)}>
                                      <Icon name="clock" size={12} /> 运行归档
                                    </Button>
                                  )}
                                  {reportArtifact?.download_url && (
                                    <Button
                                      variant="secondary"
                                      size="xs"
                                      onClick={() => apiDownload(reportArtifact.download_url, `${p.data?.skill_id}_report.md`, true).catch(() => {})}
                                    >
                                      <Icon name="download" size={12} /> 下载报告
                                    </Button>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                      </Card>

                      <div className="flex items-center justify-between text-[11px] text-muted-foreground px-1">
                        <span className="font-mono">{fmtTime(m.created_at)}</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(m.content).catch(() => {})
                              pushToast({ title: '已复制回复', variant: 'success' })
                            }}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground cursor-pointer"
                          >
                            <Icon name="copy" size={11} /> 复制
                          </button>
                          <button
                            type="button"
                            onClick={() => handleFeedback(m, 'like')}
                            className={cn(
                              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 cursor-pointer',
                              m.feedback === 'like' ? 'bg-accent text-primary' : 'hover:bg-muted hover:text-foreground'
                            )}
                          >
                            <Icon name="thumbsUp" size={11} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleFeedback(m, 'dislike')}
                            className={cn(
                              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 cursor-pointer',
                              m.feedback === 'dislike' ? 'bg-err-soft text-err' : 'hover:bg-muted hover:text-foreground'
                            )}
                          >
                            <Icon name="thumbsDown" size={11} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              )}
            </div>
          </div>
        )}

        {/* Quiet Floating Luxury Composer */}
        <div className="px-3 pb-[max(0.65rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-5 pt-1.5 sm:pt-2 shrink-0 bg-gradient-to-t from-background via-background/90 to-transparent">
          <div className="celestial-composer mx-auto max-w-[820px] relative">
            {/* Slash Skill Picker Popover */}
            {slashQuery !== null && slashMatches.length > 0 && (
              <div className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-40 max-h-[260px] overflow-y-auto rounded-2xl border border-border bg-popover p-1.5 shadow-xl">
                <div className="px-2.5 py-1 text-[11px] text-muted-foreground border-b border-border mb-1">
                  选择 QuantSkill 附加到当前对话
                </div>
                {slashMatches.map((sk) => (
                  <button
                    key={sk.id}
                    type="button"
                    onClick={() => {
                      if (!attachedSkills.some((x) => x.id === sk.id)) setAttachedSkills((prev) => [...prev, sk])
                      setDraft((d) => d.replace(/\/\S*$/, '').trim())
                      setSlashQuery(null)
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent transition-colors cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-semibold">
                        <span className="font-mono text-primary">/{sk.name}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">{sk.description}</div>
                    </div>
                    <Badge variant="neutral">{sk.category}</Badge>
                  </button>
                ))}
              </div>
            )}

            {/* Attached Skill Chips */}
            {attachedSkills.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-4 pt-3">
                {attachedSkills.map((sk) => (
                  <span
                    key={sk.id}
                    className="inline-flex items-center gap-1 h-6 rounded-full bg-accent border border-primary/20 pl-2.5 pr-1.5 text-[11.5px] font-medium text-accent-foreground"
                  >
                    <Icon name="cube" size={11} />
                    <span>/{sk.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachedSkills((prev) => prev.filter((x) => x.id !== sk.id))}
                      className="h-4 w-4 rounded-full inline-flex items-center justify-center hover:bg-primary/15 cursor-pointer"
                    >
                      <Icon name="x" size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <textarea
              value={draft}
              onChange={(e) => {
                const v = e.target.value
                setDraft(v)
                const m = v.match(/(?:^|\s)\/([^\s]*)$/)
                setSlashQuery(m ? m[1] : null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && slashQuery !== null) {
                  setSlashQuery(null)
                  return
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (slashQuery !== null && slashMatches[0]) {
                    const sk = slashMatches[0]
                    if (!attachedSkills.some((x) => x.id === sk.id)) setAttachedSkills((prev) => [...prev, sk])
                    setDraft((d) => d.replace(/\/\S*$/, '').trim())
                    setSlashQuery(null)
                    return
                  }
                  handleSend()
                }
              }}
              rows={2}
              placeholder="描述策略构想、因子公式或研究问题…  输入 / 调用 QuantSkill"
              className="block w-full resize-none border-none bg-transparent px-4.5 pt-3.5 pb-2 text-[13.5px] leading-relaxed text-foreground placeholder:text-muted-foreground/65 outline-none shadow-none focus:outline-none focus:ring-0"
            />

            {/* Single-Row Borderless Ghost-Pill Controls */}
            <div className="flex items-center justify-between gap-1.5 px-2.5 pb-2.5 pt-1">
              <div className="scrollbar-none flex items-center gap-0.5 min-w-0 overflow-x-auto">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1 rounded-lg px-1.5 sm:px-2 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Icon name="sparkles" size={13} className="text-muted-foreground" />
                      <span>{(models.find((m) => m.id === selectedModel)?.name || selectedModel).replace('agnes-', '')}</span>
                      <Icon name="chevronDown" size={11} className="opacity-60" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {(models.length
                      ? models
                      : ([{ id: selectedModel, name: selectedModel, reasoning_efforts: ['low', 'medium', 'high'] }] as ModelInfo[])
                    ).map((m) => (
                      <DropdownMenuItem
                        key={m.id}
                        active={selectedModel === m.id}
                        onSelect={() => {
                          setSelectedModel(m.id)
                          if (m.reasoning_efforts?.length && !m.reasoning_efforts.includes(reasoning)) {
                            setReasoning(m.reasoning_efforts[0])
                          }
                        }}
                      >
                        <Icon name={selectedModel === m.id ? 'check' : 'sparkles'} size={13} />
                        <span className="font-mono text-xs flex-1">{m.name || m.id}</span>
                        {m.access_level === 'restricted' && (
                          <span className="ml-1.5 rounded bg-brass-soft px-1 py-0.5 text-[10px] text-brass">专享</span>
                        )}
                        {m.cost_per_call !== undefined && (
                          <span className="ml-1 text-[10.5px] font-mono text-muted-foreground">{m.cost_per_call}算力</span>
                        )}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <span className="h-3.5 w-px bg-border mx-0.5 shrink-0" />

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1 rounded-lg px-1.5 sm:px-2 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Icon name="zap" size={13} className="text-muted-foreground" />
                      <span>{reasoningLabel}</span>
                      <Icon name="chevronDown" size={11} className="opacity-60" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {(
                      [
                        { id: 'high', label: '深度思考' },
                        { id: 'medium', label: '标准推理' },
                        { id: 'low', label: '极速响应' },
                      ] as const
                    )
                      .filter((opt) => {
                        const allowed = models.find((m) => m.id === selectedModel)?.reasoning_efforts
                        return !allowed?.length || allowed.includes(opt.id)
                      })
                      .map((opt) => (
                      <DropdownMenuItem key={opt.id} active={reasoning === opt.id} onSelect={() => setReasoning(opt.id)}>
                        <Icon name={reasoning === opt.id ? 'check' : 'zap'} size={13} />
                        <span>{opt.label}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <span className="h-3.5 w-px bg-border mx-0.5 shrink-0" />

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1 rounded-lg px-1.5 sm:px-2 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Icon name="shield" size={13} className="text-muted-foreground" />
                      <span>
                        {approvalMode === 'ask' ? (
                          <>
                            <span className="hidden sm:inline">回测</span>需确认
                          </>
                        ) : (
                          <>
                            <span className="hidden sm:inline">自动</span>执行
                          </>
                        )}
                      </span>
                      <Icon name="chevronDown" size={11} className="opacity-60" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem active={approvalMode === 'ask'} onSelect={() => setApprovalMode('ask')}>
                      <Icon name={approvalMode === 'ask' ? 'check' : 'shield'} size={13} />
                      <span>研究与回测 (需确认)</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem active={approvalMode === 'auto'} onSelect={() => setApprovalMode('auto')}>
                      <Icon name={approvalMode === 'auto' ? 'check' : 'shield'} size={13} />
                      <span>自动执行回测</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                <span className="h-3.5 w-px bg-border mx-0.5 shrink-0" />

                <button
                  type="button"
                  onClick={() => setSlashQuery((q) => (q === null ? '' : null))}
                  className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Icon name="cube" size={13} className="text-muted-foreground" />
                  <span>技能</span>
                </button>
              </div>

              {runningRunId ? (
                <Button variant="destructive-soft" size="sm" disabled={stopping} onClick={handleStop}>
                  <Icon name="square" size={11} /> {stopping ? '正在停止...' : '停止生成'}
                </Button>
              ) : (
                <Button size="sm" onClick={() => handleSend()} disabled={!draft.trim()} className="rounded-[10px] px-3.5">
                  <Icon name="send" size={13} /> 发送
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Right-Side Resizable Artifact Panel (Desktop Split / Mobile Drawer) */}
      {artifactOpen && artifactStrat && (
        <>
          <div
            className="fixed inset-0 z-30 bg-black/35 backdrop-blur-[2px] lg:hidden"
            onClick={() => setArtifactOpen(false)}
          />
          <div
            onMouseDown={startArtifactResize}
            onDoubleClick={() => setArtifactWidth(460)}
            title="拖动调整右侧产物面板宽度（双击重置）"
            className="hidden lg:block w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-primary/25 active:bg-primary/40 transition-colors border-l border-border"
          />
          <aside
            style={{ ['--artifact-w' as any]: `${artifactWidth}px` }}
            className="fixed inset-y-0 right-0 z-40 w-full sm:w-[440px] lg:static lg:z-auto lg:w-[var(--artifact-w)] lg:max-w-[55%] shrink-0 bg-card flex flex-col min-h-0 overflow-hidden border-l border-border lg:border-l-0 shadow-2xl lg:shadow-none pt-safe pb-safe lg:pt-0 lg:pb-0"
          >
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{artifactStrat.name}</div>
              <div className="text-[11px] text-muted-foreground font-mono">
                Rev.{artifactStrat.revision} {artifactRun ? `· ${artifactRun.id} · ${artifactRun.data_version || ''}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Button variant="secondary" size="xs" onClick={() => navigate(`/strategies/${artifactStrat.id}`)}>
                <Icon name="externalLink" size={12} /> 详情页
              </Button>
              <Button variant="ghost" size="icon" onClick={() => setArtifactOpen(false)}>
                <Icon name="x" size={15} />
              </Button>
            </div>
          </div>

          <Tabs defaultValue="overview" className="flex-1 flex flex-col min-h-0">
            <TabsList className="px-4 bg-card-subtle">
              <TabsTrigger value="overview">回测概览</TabsTrigger>
              <TabsTrigger value="code">策略代码</TabsTrigger>
            </TabsList>
            <TabsContent value="overview" className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
              {artifactRun?.metrics ? (
                <>
                  <KpiStrip
                    cols={3}
                    items={[
                      {
                        label: '累计收益',
                        value: fmtPct(artifactRun.metrics.total_return, 2, true),
                        valueClass: signColor(artifactRun.metrics.total_return),
                      },
                      {
                        label: '最大回撤',
                        value: fmtPct(artifactRun.metrics.max_drawdown, 2, true, false),
                        valueClass: 'text-neg',
                      },
                      { label: '夏普比率', value: artifactRun.metrics.sharpe?.toFixed(2) ?? '—' },
                    ]}
                  />
                  {artifactRun.equity && (
                    <Card className="p-3.5">
                      <div className="text-xs font-semibold mb-2">累计收益曲线</div>
                      <EquityChart data={artifactRun.equity} height={210} />
                    </Card>
                  )}
                </>
              ) : (
                <EmptyState title="暂无回测快照" description="进入策略详情页可校验代码并发起首次历史回测。" />
              )}
            </TabsContent>
            <TabsContent value="code" className="flex-1 overflow-y-auto p-4">
              <pre
                className="rounded-xl border border-border bg-[var(--code-bg)] p-3.5 font-mono text-xs leading-relaxed overflow-x-auto"
                dangerouslySetInnerHTML={{ __html: highlightPython(artifactStrat.code) }}
              />
            </TabsContent>
          </Tabs>
        </aside>
        </>
      )}

      {/* External Strategy Translation Dialog */}
      <Dialog open={translateOpen} onOpenChange={setTranslateOpen}>
        <DialogContent
          title={
            <>
              <Icon name="repeat" size={16} /> 外部策略转写
            </>
          }
          description="粘贴外部平台源码，Agent 将提炼策略意图、标注缺失假设与接口差异并生成可校验草稿。"
          size="lg"
        >
          <div className="flex flex-col gap-3.5">
            <div className="flex items-center gap-2">
              {(['auto', 'tbqy', 'vnpy', 'mt5'] as const).map((p) => (
                <Button key={p} variant={trPlatform === p ? 'default' : 'secondary'} size="xs" onClick={() => setTrPlatform(p)}>
                  {p === 'auto' ? '自动识别' : p.toUpperCase()}
                </Button>
              ))}
            </div>
            <Textarea
              value={trCode}
              onChange={(e) => setTrCode(e.target.value)}
              rows={10}
              className="font-mono text-xs bg-[var(--code-bg)]"
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setTranslateOpen(false)}>
                取消
              </Button>
              <Button size="sm" onClick={handleTranslate}>
                <Icon name="sparkles" size={13} /> 提交转写
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* QuantSkill Center Dialog */}
      <Dialog open={skillCenterOpen} onOpenChange={setSkillCenterOpen}>
        <DialogContent
          title={
            <>
              <Icon name="cube" size={16} /> QuantSkill 技能中心
            </>
          }
          description="可组合的标准化量化分析能力，点击添加到对话即可附带技能标签执行。"
          size="lg"
        >
          <div className="flex flex-col gap-3">
            <Input
              value={skillSearch}
              onChange={(e) => setSkillSearch(e.target.value)}
              placeholder="搜索技能名称或用途..."
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[380px] overflow-y-auto">
              {skills
                .filter((s) => !skillSearch || (s.name + s.description).toLowerCase().includes(skillSearch.toLowerCase()))
                .map((sk) => (
                  <Card key={sk.id} className="p-3.5 flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[13.5px] font-semibold">{sk.name}</span>
                      <Badge variant="accent">{sk.category}</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">{sk.description}</p>
                    <div className="mt-auto pt-1 flex justify-end">
                      <Button
                        size="xs"
                        variant="soft"
                        onClick={() => {
                          if (!attachedSkills.some((x) => x.id === sk.id)) setAttachedSkills((prev) => [...prev, sk])
                          setSkillCenterOpen(false)
                          pushToast({ title: `已添加技能 /${sk.name}`, variant: 'success' })
                        }}
                      >
                        <Icon name="plus" size={11} /> 添加到对话
                      </Button>
                    </div>
                  </Card>
                ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
