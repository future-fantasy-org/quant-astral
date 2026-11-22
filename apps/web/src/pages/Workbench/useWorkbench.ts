/*
 * 工作台核心状态 hook：会话消息 + AgentRun SSE 流。
 *
 * SSE 纪律（旧版踩坑总结，B/C/D 若复用请保持）：
 * 1. part 一律按真实 part_id 去重合并（part_created 幂等 upsert；part_appended 只追加增量）。
 *    后端 events 端点无 Last-Event-ID 时会**从头重放全部事件**，重放靠 part_id + seq 双重去重。
 * 2. handler 经 handlersRef 传递，渲染期更新 current —— SSE 回调永远拿到最新闭包，
 *    不会用旧闭包把消息写进过期会话（旧版白屏/清空消息的根因）。
 * 3. run_finished 终态后关闭流并重拉权威消息快照对账（乐观状态以服务端为准）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { connectSSE, type SSEClient, type SSEHandlers } from '@/lib/sse'
import { refreshBadges } from '@/lib/badges'
import { toast } from '@/components/ui/toast'
import { useAppStore } from '@/store/app'
import type {
  ApprovalPartData,
  CardRunResultData,
  ChatRunResponse,
  Conversation,
  ConversationMessages,
  Message,
  Page,
  Part,
  RunEvent,
} from '@/types/api'

export interface ReportTarget {
  runId: string
  title: string
  kind: 'backtest' | 'factor_analysis'
}

const TERMINAL_RUN_STATUS = ['succeeded', 'failed', 'cancelled']

function maxSeqEnd(messages: Message[]): number {
  let max = 0
  for (const m of messages) for (const p of m.parts) max = Math.max(max, p.seq_end ?? 0)
  return max
}

function makeUserMessage(id: string, text: string): Message {
  return {
    id,
    role: 'user',
    content: text,
    parts: [],
    status: 'done',
    error: null,
    feedback: null,
    created_at: new Date().toISOString(),
  }
}

function makeAssistantPlaceholder(id: string): Message {
  return {
    id,
    role: 'assistant',
    content: '',
    parts: [],
    status: 'streaming',
    error: null,
    feedback: null,
    created_at: new Date().toISOString(),
  }
}

/** 按 part_id 更新任意消息里的 part */
function mapPartAny(messages: Message[], partId: string, fn: (p: Part) => Part): Message[] {
  return messages.map((m) =>
    m.parts.some((p) => p.part_id === partId)
      ? { ...m, parts: m.parts.map((p) => (p.part_id === partId ? fn(p) : p)) }
      : m,
  )
}

/** part_created 幂等 upsert：消息存在则按 part_id 合并，不存在则新建助手消息 */
function upsertPartCreated(messages: Message[], messageId: string, part: Part): Message[] {
  const updated = messages.map((m) => {
    if (m.id !== messageId) return m
    const exists = m.parts.some((p) => p.part_id === part.part_id)
    return { ...m, parts: exists ? m.parts.map((p) => (p.part_id === part.part_id ? { ...p, ...part } : p)) : [...m.parts, part] }
  })
  if (updated.some((m) => m.id === messageId)) return updated
  const placeholder = makeAssistantPlaceholder(messageId)
  placeholder.parts = [part]
  return [...updated, placeholder]
}

function scanReportTarget(messages: Message[]): ReportTarget | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts = messages[i].parts
    for (let j = parts.length - 1; j >= 0; j--) {
      const p = parts[j]
      if (p.kind === 'card' && p.type === 'card/run_result') {
        const d = p.data as unknown as CardRunResultData
        if (d?.run_id) {
          return {
            runId: d.run_id,
            title: d.run_type === 'factor_analysis' ? '因子分析报告' : '回测报告',
            kind: d.run_type ?? 'backtest',
          }
        }
      }
    }
  }
  return null
}

export interface WorkbenchApi {
  messages: Message[]
  loading: boolean
  running: { runId: string } | null
  report: ReportTarget | null
  rightOpen: boolean
  setRightOpen: (open: boolean) => void
  openReport: (target: ReportTarget) => void
  send: (input: string, opts?: { skillIds?: string[]; templateId?: string }) => Promise<void>
  cancel: () => Promise<void>
  resend: (messageId: string, input: string) => Promise<void>
  resolveApproval: (approval: ApprovalPartData, decision: 'approve' | 'reject') => Promise<void>
  setFeedback: (messageId: string, value: 'like' | 'dislike') => Promise<void>
  conversationTitle: string
}

export function useWorkbench(): WorkbenchApi {
  const token = useAppStore((s) => s.token)
  const activeConversationId = useAppStore((s) => s.activeConversationId)

  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(false)
  const [running, setRunning] = useState<{ runId: string } | null>(null)
  const [report, setReport] = useState<ReportTarget | null>(null)
  const [rightOpen, setRightOpen] = useState(false)
  const [conversationTitle, setConversationTitle] = useState('')

  const appliedSeqRef = useRef(0)
  const sseRef = useRef<SSEClient | null>(null)
  const skipNextLoadRef = useRef(false)
  const convIdRef = useRef(activeConversationId)
  convIdRef.current = activeConversationId

  const closeStream = useCallback(() => {
    sseRef.current?.close()
    sseRef.current = null
  }, [])

  const reloadMessages = useCallback(
    async (conversationId: string) => {
      if (!conversationId) return
      try {
        const data = await api.get<ConversationMessages>(
          `/chat/conversations/${conversationId}/messages`,
          { limit: 100 },
        )
        // 会话已切换则丢弃过期响应
        if (convIdRef.current !== conversationId) return
        setMessages(data.messages)
        appliedSeqRef.current = maxSeqEnd(data.messages)
        const target = scanReportTarget(data.messages)
        if (target) setReport(target)
      } catch {
        /* 快照失败保留现状态，等下一次事件 */
      }
    },
    [],
  )

  // ---- SSE 事件处理（渲染期刷新 ref，connectSSE 每次读最新闭包） ----
  const handlersRef = useRef<SSEHandlers<RunEvent>>({
    onEvent: () => {},
    onError: () => {},
  })

  const processEvent = useCallback(
    (ev: RunEvent) => {
      if (ev.seq <= appliedSeqRef.current) return // 重放去重（快照已含）
      appliedSeqRef.current = ev.seq

      switch (ev.type) {
        case 'run_started':
          break
        case 'part_created': {
          if ('part' in ev && 'message_id' in ev) {
            const part = ev.part
            setMessages((ms) => upsertPartCreated(ms, ev.message_id ?? '', part))
            // run_result 卡片 → 绑定右栏报告
            if (part.kind === 'card' && part.type === 'card/run_result') {
              const d = part.data as unknown as CardRunResultData
              if (d?.run_id) {
                setReport({
                  runId: d.run_id,
                  title: d.run_type === 'factor_analysis' ? '因子分析报告' : '回测报告',
                  kind: d.run_type ?? 'backtest',
                })
                setRightOpen(true)
              }
            }
          }
          break
        }
        case 'part_appended': {
          if ('delta' in ev && 'part_id' in ev) {
            const delta = ev.delta ?? ''
            setMessages((ms) =>
              mapPartAny(ms, ev.part_id, (p) => ({ ...p, content: (p.content ?? '') + delta })),
            )
          }
          break
        }
        case 'part_updated': {
          if ('patch' in ev && 'part_id' in ev) {
            const patch = ev.patch
            setMessages((ms) =>
              mapPartAny(ms, ev.part_id, (p) => ({
                ...p,
                status: patch.status ?? p.status,
                content: patch.content ?? p.content,
                data: patch.data ?? p.data,
              })),
            )
          }
          break
        }
        case 'tool_call': {
          // 一个工具调用只占一行：合并进对应 activity part
          if ('part_id' in ev) {
            const { tool, args, result_summary } = ev
            setMessages((ms) =>
              mapPartAny(ms, ev.part_id, (p) => ({
                ...p,
                kind: p.kind ?? 'activity',
                data: { ...(p.data ?? {}), tool, args, result_summary },
              })),
            )
          }
          break
        }
        case 'approval_required': {
          if ('approval_id' in ev) {
            const { approval_id, run_id, action, target, summary } = ev
            setMessages((ms) => {
              if (ms.some((m) => m.parts.some((p) => (p.data as ApprovalPartData | null)?.approval_id === approval_id))) {
                return ms
              }
              const part: Part = {
                part_id: `ap_${approval_id}`,
                kind: 'approval',
                type: `approval/${action}`,
                status: 'pending',
                content: '',
                data: { approval_id, run_id, action, target, summary },
                seq_start: ev.seq,
                seq_end: ev.seq,
              }
              // 挂到最后一条助手消息；没有则新建
              const lastAssistant = [...ms].reverse().find((m) => m.role === 'assistant')
              if (!lastAssistant) return upsertPartCreated(ms, `pending_${run_id}`, part)
              return ms.map((m) => (m.id === lastAssistant.id ? { ...m, parts: [...m.parts, part] } : m))
            })
          }
          break
        }
        case 'approval_finished': {
          if ('approval_id' in ev) {
            const { approval_id, decision } = ev
            const status = decision === 'approve' ? 'approved' : 'rejected'
            setMessages((ms) =>
              ms.map((m) => ({
                ...m,
                parts: m.parts.map((p) =>
                  (p.data as ApprovalPartData | null)?.approval_id === approval_id
                    ? { ...p, status, data: { ...(p.data as object), result: decision } }
                    : p,
                ),
              })),
            )
          }
          break
        }
        case 'run_finished': {
          const status = 'status' in ev ? ev.status : 'succeeded'
          const error = 'error' in ev ? ev.error : null
          setRunning(null)
          closeStream()
          useAppStore.getState().bumpConversations()
          void refreshBadges()
          const convId = convIdRef.current
          if (convId) void reloadMessages(convId) // 终态对账：拉权威快照
          if (status === 'failed') toastError(error ?? '运行失败')
          break
        }
        default:
          break
      }
    },
    [closeStream, reloadMessages],
  )

  handlersRef.current = {
    // 事件类型在 SSE event: 字段，payload 不含 type —— 合并后再分发
    onEvent: (event, data) => {
      try {
        processEvent({ ...(data as object), type: event } as RunEvent)
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[workbench] processEvent failed', err, data)
      }
    },
    onError: (err) => {
      // eslint-disable-next-line no-console
      console.warn('[workbench] SSE error', err)
    },
  }

  function toastError(message: string) {
    toast.error(message)
  }

  const startStream = useCallback((runId: string) => {
    sseRef.current?.close()
    appliedSeqRef.current = 0 // 新 run 事件 seq 从 1 开始
    setRunning({ runId })
    sseRef.current = connectSSE<RunEvent>(
      `/quantApi/agent_quant/api/chat/runs/${runId}/events`,
      handlersRef,
    )
  }, [])

  // ---- 会话切换：加载快照 + 恢复运行中的流 ----
  useEffect(() => {
    if (!token) return
    if (skipNextLoadRef.current) {
      skipNextLoadRef.current = false
      return
    }
    closeStream()
    setRunning(null)
    setReport(null)
    setRightOpen(false)
    appliedSeqRef.current = 0
    if (!activeConversationId) {
      setMessages([])
      setConversationTitle('')
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    api
      .get<ConversationMessages>(`/chat/conversations/${activeConversationId}/messages`, { limit: 100 })
      .then((data) => {
        if (!alive) return
        setMessages(data.messages)
        appliedSeqRef.current = maxSeqEnd(data.messages)
        const target = scanReportTarget(data.messages)
        if (target) {
          setReport(target)
          setRightOpen(true) // 原型行为：会话带报告时打开右栏
        }
        // 恢复仍在运行的 AgentRun（events 端点会从头重放，靠 seq 去重）
        const act = (data.active_runs ?? []).find((r) => !TERMINAL_RUN_STATUS.includes(r.status))
        if (act) {
          setRunning({ runId: act.run_id })
          sseRef.current = connectSSE<RunEvent>(
            `/quantApi/agent_quant/api/chat/runs/${act.run_id}/events`,
            handlersRef,
          )
        }
      })
      .catch(() => {
        if (alive) setMessages([])
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    void api
      .get<Page<Conversation>>('/chat/conversations', { limit: 100, archived: false })
      .then((page) => {
        if (!alive) return
        const conv = page.items.find((c) => c.id === activeConversationId)
        setConversationTitle(conv?.title ?? '')
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [activeConversationId, token, closeStream])

  useEffect(() => () => closeStream(), [closeStream])

  // ---- 动作 ----
  const send = useCallback(
    async (input: string, opts: { skillIds?: string[]; templateId?: string } = {}) => {
      const text = input.trim()
      if (!text || running) return
      const store = useAppStore.getState()
      const tempId = `tmp-${Date.now()}`
      setMessages((ms) => [...ms, makeUserMessage(tempId, text)])
      setRunning({ runId: '' })
      try {
        const resp = await api.post<ChatRunResponse>(
          '/chat/runs',
          {
            conversation_id: convIdRef.current ?? undefined,
            input: text,
            model: store.modelPreference ?? undefined,
            reasoning_effort: store.effortPreference ?? undefined,
            approval_mode: store.defaultApproval,
            skill_ids: opts.skillIds?.length ? opts.skillIds : undefined,
            template_id: opts.templateId,
          },
          { idempotencyKey: crypto.randomUUID() },
        )
        setMessages((ms) => [
          ...ms.map((m) => (m.id === tempId ? { ...m, id: resp.input_message_id } : m)),
          makeAssistantPlaceholder(resp.output_message_id),
        ])
        setConversationTitle((prev) => prev || text.slice(0, 20))
        if (resp.conversation_id !== convIdRef.current) {
          skipNextLoadRef.current = true
          store.setActiveConversation(resp.conversation_id)
          convIdRef.current = resp.conversation_id
        }
        store.bumpConversations()
        startStream(resp.run_id)
      } catch (err) {
        setMessages((ms) => ms.filter((m) => m.id !== tempId))
        setRunning(null)
        toastError((err as Error).message)
      }
    },
    [running, startStream],
  )

  const cancel = useCallback(async () => {
    const runId = running?.runId
    if (!runId) return
    try {
      await api.post(`/chat/runs/${runId}/cancel`)
    } catch (err) {
      toastError((err as Error).message)
    }
  }, [running])

  const resend = useCallback(
    async (messageId: string, input: string) => {
      const text = input.trim()
      if (!text || running) return
      const store = useAppStore.getState()
      try {
        const resp = await api.post<ChatRunResponse>(`/chat/messages/${messageId}/resend`, {
          input: text,
          model: store.modelPreference ?? undefined,
          reasoning_effort: store.effortPreference ?? undefined,
          approval_mode: store.defaultApproval,
        })
        setMessages((ms) => {
          const idx = ms.findIndex((m) => m.id === messageId)
          const head = idx >= 0 ? ms.slice(0, idx) : ms
          return [...head, makeUserMessage(resp.input_message_id, text), makeAssistantPlaceholder(resp.output_message_id)]
        })
        if (resp.conversation_id !== convIdRef.current) {
          skipNextLoadRef.current = true
          store.setActiveConversation(resp.conversation_id)
          convIdRef.current = resp.conversation_id
        }
        store.bumpConversations()
        startStream(resp.run_id)
      } catch (err) {
        toastError((err as Error).message)
      }
    },
    [running, startStream],
  )

  const resolveApproval = useCallback(
    async (approval: ApprovalPartData, decision: 'approve' | 'reject') => {
      // 即时置态 + toast；SSE part_updated 会随后确认
      setMessages((ms) =>
        ms.map((m) => ({
          ...m,
          parts: m.parts.map((p) =>
            (p.data as ApprovalPartData | null)?.approval_id === approval.approval_id
              ? { ...p, status: decision === 'approve' ? 'approved' : 'rejected' }
              : p,
          ),
        })),
      )
      try {
        await api.post(
          `/chat/runs/${approval.run_id}/strategy-create-approvals/${approval.approval_id}/resolve`,
          { decision },
        )
        if (decision === 'approve') toast.success('已批准，任务继续执行')
        else toast.success('已拒绝本次操作')
      } catch (err) {
        toastError((err as Error).message)
        const convId = convIdRef.current
        if (convId) void reloadMessages(convId)
      }
    },
    [reloadMessages],
  )

  const setFeedback = useCallback(async (messageId: string, value: 'like' | 'dislike') => {
    let next: 'like' | 'dislike' | null = value
    setMessages((ms) =>
      ms.map((m) => {
        if (m.id !== messageId) return m
        next = m.feedback === value ? null : value
        return { ...m, feedback: next }
      }),
    )
    try {
      await api.put(`/chat/messages/${messageId}/feedback`, { feedback: next })
    } catch {
      const convId = convIdRef.current
      if (convId) void reloadMessages(convId)
    }
  }, [reloadMessages])

  const openReport = useCallback((target: ReportTarget) => {
    setReport(target)
    setRightOpen(true)
  }, [])

  return useMemo(
    () => ({
      messages,
      loading,
      running,
      report,
      rightOpen,
      setRightOpen,
      openReport,
      send,
      cancel,
      resend,
      resolveApproval,
      setFeedback,
      conversationTitle,
    }),
    [
      messages,
      loading,
      running,
      report,
      rightOpen,
      openReport,
      send,
      cancel,
      resend,
      resolveApproval,
      setFeedback,
      conversationTitle,
    ],
  )
}
