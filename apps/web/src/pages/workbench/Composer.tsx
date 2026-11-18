import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Loader2, SendHorizontal, Square, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import type { ChatModels, QuantSkill } from '@/types/api'

export interface ComposerState {
  model: string
  reasoning_effort: string
  approval_mode: string
}

type OptionKey = 'model' | 'reasoning_effort' | 'approval_mode'

const OPTION_META: { key: OptionKey; label: string }[] = [
  { key: 'model', label: '模型' },
  { key: 'reasoning_effort', label: '思考' },
  { key: 'approval_mode', label: '审批' },
]

const EFFORT_LABEL: Record<string, string> = { low: '快速', medium: '标准', high: '深入' }
const APPROVAL_LABEL: Record<string, string> = { ask: '执行前确认', auto: '自动批准' }

function optionLabel(key: OptionKey, value: string): string {
  if (key === 'reasoning_effort') return EFFORT_LABEL[value] ?? value
  if (key === 'approval_mode') return APPROVAL_LABEL[value] ?? value
  return value
}

export function Composer({
  onSend,
  onStop,
  running,
  stopping,
  state,
  onStateChange,
  skills,
  attachedSkills,
  onAttachSkill,
  onDetachSkill,
  seed,
}: {
  onSend: (text: string) => void
  onStop: () => void
  running: boolean
  stopping: boolean
  state: ComposerState
  onStateChange: (s: ComposerState) => void
  skills: QuantSkill[]
  attachedSkills: QuantSkill[]
  onAttachSkill: (s: QuantSkill) => void
  onDetachSkill: (id: string) => void
  seed?: { text: string; id: number } | null
}) {
  const [text, setText] = useState('')
  const [openOption, setOpenOption] = useState<OptionKey | 'skill' | null>(null)
  const [models, setModels] = useState<ChatModels | null>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)

  // 设置页的默认执行权限作为初始值
  useEffect(() => {
    const pref = localStorage.getItem('qa.approval')
    if (pref === 'ask' || pref === 'auto') onStateChange({ ...state, approval_mode: pref })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (seed?.text) {
      setText(seed.text)
      taRef.current?.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.id])

  useEffect(() => {
    api
      .get<ChatModels>('/chat/models')
      .then((m) => setModels(m))
      .catch(() => setModels({ models: [], reasoning_efforts: ['low', 'medium', 'high'], approval_modes: ['ask', 'auto'] }))
  }, [])

  const options: Record<OptionKey, string[]> = {
    model: models?.models?.length ? models.models : [state.model],
    reasoning_effort: models?.reasoning_efforts ?? ['low', 'medium', 'high'],
    approval_mode: models?.approval_modes ?? ['ask', 'auto'],
  }

  const slashQuery = openOption === 'skill' ? text.replace(/^\//, '').toLowerCase() : ''
  const filteredSkills = skills.filter(
    (s) => s.name.toLowerCase().includes(slashQuery) || s.id.toLowerCase().includes(slashQuery),
  )

  const send = () => {
    const t = text.trim()
    if (!t || (running && !stopping)) return
    onSend(t)
    setText('')
    setOpenOption(null)
  }

  return (
    <div className="relative mx-4 mb-3.5">
      {/* 弹出选项 */}
      {openOption && openOption !== 'skill' && (
        <div className="absolute bottom-[calc(100%+7px)] left-0 z-20 w-64 rounded-xl border border-line bg-surface p-1.5 shadow-panel">
          {OPTION_META.filter((m) => m.key === openOption).map((m) => (
            <div key={m.key}>
              <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted/70">{m.label}</p>
              {options[m.key].map((v) => (
                <button
                  key={v}
                  onClick={() => {
                    onStateChange({ ...state, [m.key]: v })
                    setOpenOption(null)
                    taRef.current?.focus()
                  }}
                  className={cn(
                    'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-surface-3',
                    state[m.key] === v ? 'font-medium text-accent-strong' : 'text-ink',
                  )}
                >
                  {optionLabel(m.key, v)}
                  {state[m.key] === v && <span className="text-accent">✓</span>}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {openOption === 'skill' && (
        <div className="absolute bottom-[calc(100%+7px)] left-0 z-20 w-72 rounded-xl border border-line bg-surface p-1.5 shadow-panel">
          <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted/70">QuantSkill</p>
          {filteredSkills.length === 0 ? (
            <p className="px-2.5 py-3 text-xs text-muted">没有匹配的技能</p>
          ) : (
            filteredSkills.slice(0, 8).map((s) => (
              <button
                key={s.id}
                onClick={() => {
                  onAttachSkill(s)
                  setText('')
                  setOpenOption(null)
                  taRef.current?.focus()
                }}
                className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-3"
              >
                <span className="block text-[13px] text-ink">{s.name}</span>
                <span className="block truncate text-xs text-muted">{s.description}</span>
              </button>
            ))
          )}
        </div>
      )}

      <div className="rounded-xl border border-[#dddaeb] bg-surface shadow-panel transition-colors focus-within:border-[#c5b4ed] dark:border-line dark:focus-within:border-accent/50">
        {/* 附加的技能标签 */}
        {attachedSkills.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
            {attachedSkills.map((s) => (
              <span key={s.id} className="inline-flex items-center gap-1 rounded-full bg-accent-tint px-2.5 py-1 text-xs font-medium text-accent-strong">
                ⚡ {s.name}
                <button aria-label={`移除技能 ${s.name}`} onClick={() => onDetachSkill(s.id)} className="rounded-full p-0.5 hover:bg-accent-tint-hover">
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={taRef}
          value={text}
          rows={2}
          aria-label="研究问题输入"
          placeholder="描述你的研究想法…（Enter 发送，Shift+Enter 换行，输入 / 检索 QuantSkill）"
          className="max-h-40 min-h-11 w-full resize-none bg-transparent px-3.5 pb-1 pt-3 text-[14px] leading-relaxed text-ink outline-none placeholder:text-muted/60"
          onChange={(e) => {
            setText(e.target.value)
            if (e.target.value.startsWith('/')) setOpenOption('skill')
            else if (openOption === 'skill') setOpenOption(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (openOption === 'skill' && filteredSkills.length > 0 && text.startsWith('/')) return
              send()
            }
            if (e.key === 'Escape') setOpenOption(null)
          }}
          disabled={running}
        />
        <div className="flex items-center gap-0.5 px-2 pb-2">
          {OPTION_META.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setOpenOption(openOption === m.key ? null : m.key)}
              aria-expanded={openOption === m.key}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted transition-colors hover:bg-surface-3 hover:text-ink',
                openOption === m.key && 'bg-accent-tint text-accent-strong',
              )}
            >
              {m.label} · {optionLabel(m.key, state[m.key])}
              <ChevronDown size={12} />
            </button>
          ))}
          <div className="ml-auto">
            {running ? (
              <Button
                variant="danger"
                size="icon"
                aria-label={stopping ? '正在停止' : '停止生成'}
                title={stopping ? '正在停止…' : '停止生成（仅停止本轮对话，不影响已提交的回测/分析任务）'}
                onClick={onStop}
                disabled={stopping}
              >
                {stopping ? <Loader2 className="animate-spin" /> : <Square size={13} />}
              </Button>
            ) : (
              <Button variant="default" size="icon" aria-label="发送" title="发送（Enter）" onClick={send} disabled={!text.trim()}>
                <SendHorizontal size={15} />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
