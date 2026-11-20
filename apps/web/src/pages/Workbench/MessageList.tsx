/*
 * 消息列表 + 空白态。
 * 空白态对齐 desk.js blank()：mark + 大标题 + 模板分组卡（auto_backtest 徽标）
 * + QuantSkill / 策略翻译入口卡。
 */
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Icon, Mark } from '@/lib/icons'
import { cn } from '@/lib/utils'
import type { ChatTemplate, Message } from '@/types/api'
import type { WorkbenchApi } from './useWorkbench'
import { ActivityPart, ApprovalPart, CardPart, TextPart } from './parts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogActions, DialogContent } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'

const GROUP_META: Array<{ group: string; icon: string; label?: string }> = [
  { group: '策略', icon: 'layers' },
  { group: '因子', icon: 'bars' },
  { group: '数据查询', icon: 'search' },
  { group: 'QuantSkill', icon: 'spark' },
  { group: '常用工具', icon: 'settings' },
]

function templateGroup(t: ChatTemplate): string {
  return t.group.startsWith('策略') ? '策略' : t.group
}

export function BlankState({
  templates,
  onUseTemplate,
}: {
  templates: ChatTemplate[]
  onUseTemplate: (t: ChatTemplate) => void
}) {
  const groups = GROUP_META.map((meta) => ({
    ...meta,
    items: templates.filter((t) => templateGroup(t) === meta.group),
  })).filter((g) => g.items.length)

  return (
    <div className="chat-start mx-auto max-w-[760px] pb-[10px]" style={{ paddingTop: 'clamp(20px,7vh,80px)' }}>
      <Mark size={40} className="mb-[9px] text-accent" />
      <h1 className="m-0">今天想研究什么？</h1>
      <p className="mt-[5px] text-muted">选一个模板开始，或输入你的研究问题。</p>
      <div className="mt-[19px] grid gap-[14px]" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(220px,100%),1fr))' }}>
        {groups.flatMap((g) =>
          g.items.map((t) => (
            <button
              key={t.id}
              type="button"
              className="grid min-h-[88px] cursor-pointer gap-1.5 rounded-card border border-line bg-paper p-[16px] text-left hover:border-[#bfa9ec] hover:bg-[#faf8ff]"
              onClick={() => onUseTemplate(t)}
            >
              <b className="flex items-center gap-1.5">
                <Icon name={g.icon} className="text-accent" />
                {t.name}
                {t.auto_backtest ? <Badge tone="accent">自动回测</Badge> : null}
              </b>
              <small className="leading-normal text-muted">{t.description}</small>
            </button>
          )),
        )}
        <Link
          to="/skills"
          className="grid min-h-[88px] gap-1.5 rounded-card border border-line bg-paper p-[16px] text-left no-underline hover:border-[#bfa9ec] hover:bg-[#faf8ff]"
        >
          <b className="flex items-center gap-1.5 text-ink">
            <Icon name="spark" className="text-accent" />
            QuantSkill
          </b>
          <small className="leading-normal text-muted">运行可复用的研究技能</small>
        </Link>
        <Link
          to="/translation"
          className="grid min-h-[88px] gap-1.5 rounded-card border border-line bg-paper p-[16px] text-left no-underline hover:border-[#bfa9ec] hover:bg-[#faf8ff]"
        >
          <b className="flex items-center gap-1.5 text-ink">
            <Icon name="code" className="text-accent" />
            策略翻译
          </b>
          <small className="leading-normal text-muted">导入源代码并确认策略意图</small>
        </Link>
      </div>
    </div>
  )
}

function MessageBubble({
  message,
  api,
  busy,
  onEdit,
}: {
  message: Message
  api: WorkbenchApi
  busy: boolean
  onEdit: (m: Message) => void
}) {
  const user = message.role === 'user'
  const assistantText = message.parts
    .filter((p) => p.kind === 'text')
    .map((p) => p.content ?? '')
    .join('\n\n')
  const display = user ? message.content : assistantText || message.content

  return (
    <article className={cn('mb-[14px] flex items-start gap-[9px]', user ? 'mine' : 'theirs')}>
      <span
        className={cn(
          'avatar grid h-[31px] w-[31px] shrink-0 place-items-center rounded-[9px] leading-none',
          user
            ? 'bg-tint text-[var(--avatar-ink)]'
            : 'assistant border border-[var(--avatar-border)] bg-paper text-[var(--avatar-ink)]',
        )}
      >
        {user ? <Icon name="user" size={16} /> : <Mark size={22} />}
      </span>
      <div className="message-body min-w-0 max-w-full flex-1">
        <div
          className={cn(
            'message-text wrap-anywhere rounded-[10px] px-[12px] py-[10px] text-[0.97rem] leading-[1.7]',
            user
              ? 'inline-block whitespace-pre-wrap bg-tint'
              : 'border border-line bg-paper',
          )}
        >
          {user ? (
            <div>{display}</div>
          ) : (
            <>
              {message.parts.length ? (
                message.parts.map((part) => {
                  if (part.kind === 'text') {
                    return <TextPart key={part.part_id} content={part.content ?? ''} />
                  }
                  if (part.kind === 'activity') return <ActivityPart key={part.part_id} part={part} />
                  if (part.kind === 'approval')
                    return (
                      <ApprovalPart
                        key={part.part_id}
                        part={part}
                        onResolve={(a, d) => void api.resolveApproval(a, d)}
                      />
                    )
                  if (part.kind === 'card')
                    return <CardPart key={part.part_id} part={part} onOpenReport={api.openReport} />
                  return null
                })
              ) : (
                <TextPart content={display} />
              )}
              {!display && busy && !message.parts.length ? (
                <p role="status" className="text-sm text-muted">
                  正在整理研究请求…
                </p>
              ) : null}
            </>
          )}
        </div>
        {/* .msg-tools：0.76rem / 23px 高 / 2px 6px 内距 / 透明度 0.57→hover 1 / 按下态 accent+tint */}
        <div className="msg-tools mt-[2px] flex flex-wrap gap-px opacity-57 transition-opacity focus-within:opacity-100 hover:opacity-100 [&_button]:min-h-[23px] [&_button]:px-[6px] [&_button]:py-[2px] [&_button]:text-[0.76rem] [&_button]:leading-[1.25] [&_button[aria-pressed=true]]:bg-tint [&_button[aria-pressed=true]]:text-accent">
          {user ? (
            <Button variant="ghost" size="sm" onClick={() => onEdit(message)}>
              <Icon name="edit" size={13} /> 编辑
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(display)
                    toast.success('已复制回复')
                  } catch {
                    toast.error('复制失败，请手动选择文本')
                  }
                }}
              >
                <Icon name="copy" size={13} /> 复制
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={message.feedback === 'like'}
                onClick={() => void api.setFeedback(message.id, 'like')}
              >
                赞
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={message.feedback === 'dislike'}
                onClick={() => void api.setFeedback(message.id, 'dislike')}
              >
                踩
              </Button>
            </>
          )}
        </div>
      </div>
    </article>
  )
}

export function MessageList({ api, templates }: { api: WorkbenchApi; templates: ChatTemplate[] }) {
  const feedRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const [editing, setEditing] = useState<Message | null>(null)
  const [editValue, setEditValue] = useState('')

  // 流式输出时贴底滚动（用户上翻则暂停贴底）
  useEffect(() => {
    const feed = feedRef.current
    if (feed && stickRef.current) feed.scrollTop = feed.scrollHeight
  }, [api.messages])

  const empty = !api.loading && api.messages.length === 0

  return (
    <div
      ref={feedRef}
      className="chat-feed min-h-0 flex-1 overflow-y-auto pt-[21px] pr-[15px] pb-[10px] pl-[16px] [scrollbar-gutter:stable] max-[1100px]:pr-[10px] max-[1100px]:pl-[10px]"
      onScroll={(e) => {
        const el = e.target as HTMLDivElement
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}
    >
      {api.loading ? (
        <div className="grid gap-3 p-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-soft" />
          ))}
        </div>
      ) : empty ? (
        <BlankState
          templates={templates}
          onUseTemplate={(t) => {
            window.dispatchEvent(new CustomEvent('qa:seed-composer', { detail: { text: t.prompt, templateId: t.id } }))
          }}
        />
      ) : (
        <>
          {api.messages.map((m) => (
            <MessageBubble
              key={m.id}
              message={m}
              api={api}
              busy={api.running != null}
              onEdit={(msg) => {
                setEditing(msg)
                setEditValue(msg.content)
              }}
            />
          ))}
          {api.running != null && api.running.runId === '' ? (
            <article className="mb-[14px] flex items-start gap-[9px]">
              <span className="avatar assistant grid h-[31px] w-[31px] shrink-0 place-items-center rounded-[9px] border border-[var(--avatar-border)] bg-paper leading-none text-[var(--avatar-ink)]">
                <Mark size={22} />
              </span>
              <span className="rounded-[10px] border border-line bg-paper px-[12px] py-[10px] text-[0.97rem] leading-[1.7]" role="status">
                正在整理研究请求…
              </span>
            </article>
          ) : null}
        </>
      )}

      {/* 编辑消息重发 */}
      <Dialog open={editing != null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing && (
          <DialogContent title="编辑消息">
            <form
              className="stack grid gap-[14px]"
              onSubmit={(e) => {
                e.preventDefault()
                const value = editValue.trim()
                if (!value || api.running) return
                const id = editing.id
                setEditing(null)
                void api.resend(id, value)
              }}
            >
              <p className="text-sm text-muted">重新发送会替换这条消息及之后的回复。</p>
              <Textarea
                data-testid="edit-message-input"
                rows={4}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                required
              />
              <DialogActions>
                <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={api.running != null}>
                  重新发送
                </Button>
              </DialogActions>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}
