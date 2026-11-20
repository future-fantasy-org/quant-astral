/*
 * 输入器（对齐 desk.js composer）：Enter 发送 / Shift+Enter 换行、`/` 技能检索、
 * 模型/思考等级/执行权限三个下拉（权限默认值读 store 偏好）、运行中变停止按钮。
 * 模板点击通过 window 事件 'qa:seed-composer' 预填（携带 templateId）。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { Icon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/app'
import type { ModelInfo, QuantSkill } from '@/types/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

type PickerKey = 'model' | 'thinking' | 'approval' | 'skills' | null

const EFFORT_LABEL: Record<string, string> = { low: '快速', medium: '标准', high: '深入' }
const APPROVAL_LABEL: Record<string, string> = { ask: '执行前确认', auto: '自动运行' }

export interface SendOptions {
  skillIds?: string[]
  templateId?: string
}

export function Composer({
  running,
  onSend,
  onCancel,
}: {
  running: boolean
  onSend: (text: string, opts?: SendOptions) => void
  onCancel: () => void
}) {
  const defaultApproval = useAppStore((s) => s.defaultApproval)
  const setDefaultApproval = useAppStore((s) => s.setDefaultApproval)
  const modelPreference = useAppStore((s) => s.modelPreference)
  const setModelPreference = useAppStore((s) => s.setModelPreference)
  const effortPreference = useAppStore((s) => s.effortPreference)
  const setEffortPreference = useAppStore((s) => s.setEffortPreference)
  const composerSeed = useAppStore((s) => s.composerSeed)

  const [draft, setDraft] = useState('')
  const [picker, setPicker] = useState<PickerKey>(null)
  const [skill, setSkill] = useState<QuantSkill | null>(null)
  const [templateId, setTemplateId] = useState<string | undefined>()
  const [models, setModels] = useState<ModelInfo[]>([])
  const [skills, setSkills] = useState<QuantSkill[]>([])
  const [activeSkillIndex, setActiveSkillIndex] = useState(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // 模型与技能目录
  useEffect(() => {
    api.get<ModelInfo[]>('/chat/models').then(setModels).catch(() => setModels([]))
    api
      .get<QuantSkill[] | { items: QuantSkill[] }>('/quant-skills', { limit: 50 })
      .then((data) => setSkills(Array.isArray(data) ? data : (data.items ?? [])))
      .catch(() => setSkills([]))
  }, [])

  const model = useMemo(
    () => models.find((m) => m.id === modelPreference) ?? models[0] ?? null,
    [models, modelPreference],
  )
  const efforts = model?.reasoning_efforts ?? ['low', 'medium', 'high']
  const effort = efforts.includes(effortPreference ?? '') ? effortPreference! : efforts[Math.min(1, efforts.length - 1)]

  // 跨页预填（行情页「带入对话」等）
  useEffect(() => {
    if (composerSeed) {
      setDraft(composerSeed.text)
      useAppStore.getState().clearComposerSeed()
      textareaRef.current?.focus()
    }
  }, [composerSeed])

  // 模板预填事件
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ text: string; templateId?: string }>).detail
      setDraft(detail.text)
      setTemplateId(detail.templateId)
      setPicker(null)
      textareaRef.current?.focus()
    }
    window.addEventListener('qa:seed-composer', handler)
    return () => window.removeEventListener('qa:seed-composer', handler)
  }, [])

  const skillNeedle = draft.startsWith('/') ? draft.slice(1).trim().toLowerCase() : ''
  const skillMatches = useMemo(() => {
    if (picker !== 'skills') return []
    return skills.filter((s) =>
      `${s.name}${s.description}${s.id}`.toLowerCase().includes(skillNeedle),
    )
  }, [picker, skills, skillNeedle])

  const chooseSkill = (item: QuantSkill) => {
    setSkill(item)
    setDraft('')
    setPicker(null)
    textareaRef.current?.focus()
  }

  const submit = () => {
    const text = draft.trim()
    if (!text || running) return
    onSend(text, {
      skillIds: skill ? [skill.id] : undefined,
      templateId,
    })
    setDraft('')
    setSkill(null)
    setTemplateId(undefined)
    setPicker(null)
  }

  const optionRows = (key: Exclude<PickerKey, 'skills' | null>) => {
    if (key === 'model') {
      return models.map((m) => ({
        value: m.id,
        label: m.name,
        active: model?.id === m.id,
        choose: () => {
          setModelPreference(m.id)
          setPicker(null)
        },
      }))
    }
    if (key === 'thinking') {
      return efforts.map((value) => ({
        value,
        label: EFFORT_LABEL[value] ?? value,
        active: effort === value,
        choose: () => {
          setEffortPreference(value)
          setPicker(null)
        },
      }))
    }
    return (['ask', 'auto'] as const).map((value) => ({
      value,
      label: APPROVAL_LABEL[value],
      active: defaultApproval === value,
      choose: () => {
        setDefaultApproval(value)
        setPicker(null)
      },
    }))
  }

  const fields: Array<{ key: Exclude<PickerKey, 'skills'>; label: string; icon: string; value: string }> = [
    { key: 'model', label: '模型', icon: 'cube', value: model?.name ?? '默认' },
    { key: 'thinking', label: '思考', icon: 'spark', value: EFFORT_LABEL[effort] ?? effort },
    { key: 'approval', label: '权限', icon: 'lock', value: APPROVAL_LABEL[defaultApproval] },
  ]

  return (
    <div className="compose-wrap px-[13px] pt-2 pb-[13px]">
      <form
        className="composer relative rounded-[12px] border border-[var(--composer-border)] bg-paper px-[10px] py-[9px] shadow-panel transition-colors focus-within:border-[var(--composer-focus)]"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {/* 弹层：技能检索 / 三个选择器（原型 .skill-dropdown：absolute 上弹、330px 限宽、9px 内距、白底阴影） */}
        {picker && (
          <div className="skill-dropdown absolute bottom-[calc(100%+6px)] left-0 z-3 w-[min(100%,330px)] rounded-card border border-line bg-paper p-[9px] shadow-panel">
            {picker === 'skills' ? (
              skillMatches.length ? (
                <div className="grid max-h-72 gap-0.5 overflow-auto">
                  {skillMatches.map((item, i) => (
                    <button
                      key={item.id}
                      type="button"
                      ref={i === activeSkillIndex ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                      className={cn(
                        'flex cursor-pointer items-center justify-between gap-2 rounded-lg border-0 bg-transparent px-[9px] py-2 text-left text-[0.88rem]',
                        i === activeSkillIndex ? 'bg-tint text-accent' : 'hover:bg-soft',
                      )}
                      onClick={() => chooseSkill(item)}
                    >
                      <b>{item.name}</b>
                      <small className="text-muted">{item.description}</small>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="py-8 text-center text-muted">没有匹配的技能</p>
              )
            ) : (
              <div className="grid gap-0.5">
                {optionRows(picker).map((row) => (
                  <button
                    key={row.value}
                    type="button"
                    className={cn(
                      'flex cursor-pointer items-center justify-between gap-2 rounded-lg border-0 bg-transparent px-[9px] py-2 text-left text-[0.88rem] hover:bg-soft',
                      row.active && 'bg-tint text-accent',
                    )}
                    onClick={row.choose}
                  >
                    {row.label}
                    {row.active ? <Icon name="check" size={14} /> : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {skill ? (
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <Badge tone="accent">{skill.name}</Badge>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setSkill(null)
                textareaRef.current?.focus()
              }}
            >
              移除
            </Button>
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          id="prompt"
          name="prompt"
          rows={2}
          placeholder="输入研究问题，或用 / 选择技能"
          aria-label="研究问题"
          className="w-full resize-y border-0 bg-transparent px-[5px] py-[5px] leading-[20px] outline-none"
          style={{ minHeight: 42, maxHeight: 130 }}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setTemplateId(undefined) // 手动输入不再是模板原样
            if (e.target.value.startsWith('/')) {
              setPicker('skills')
              setActiveSkillIndex(0)
            } else if (picker === 'skills') {
              setPicker(null)
            }
          }}
          onKeyDown={(e) => {
            if (picker === 'skills' && skillMatches.length) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveSkillIndex((i) => (i + 1) % skillMatches.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveSkillIndex((i) => (i - 1 + skillMatches.length) % skillMatches.length)
                return
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                chooseSkill(skillMatches[activeSkillIndex])
                return
              }
            }
            if (e.key === 'Escape' && picker) {
              setPicker(null)
              return
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />

        <div className="composer-tools flex items-center gap-[3px]">
          {fields.map((f) => (
            <Button
              key={f.key}
              type="button"
              variant="ghost"
              className="min-h-[32px] px-[6px] text-[0.82rem]"
              title={`${f.label} · ${f.value}`}
              aria-expanded={picker === f.key}
              onClick={() => setPicker(picker === f.key ? null : f.key)}
            >
              <Icon name={f.icon} size={14} />
              {f.label}
              <Icon name="down" size={14} />
            </Button>
          ))}
          {running ? (
            <Button
              type="button"
              variant="primary"
              className="ml-auto min-h-[32px] min-w-[38px]"
              aria-label="停止生成"
              onClick={onCancel}
            >
              <Icon name="stop" size={14} />
            </Button>
          ) : (
            <Button type="submit" variant="primary" className="ml-auto min-h-[32px] min-w-[38px]" aria-label="发送">
              <Icon name="arrow" size={14} />
            </Button>
          )}
        </div>
      </form>
    </div>
  )
}
