import { useCallback, useEffect, useState } from 'react'
import { apiRequest, MSG_PREFIX } from '@/lib/api'
import { cn, fmtTime } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, EmptyState } from '@/components/ui/primitives'
import type { NotificationItem } from '@/types/api'

function dayGroupLabel(iso?: string): string {
  if (!iso) return '更早'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '更早'
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((today - target) / 86400000)
  if (diffDays === 0) return '今天'
  if (diffDays === 1) return '昨天'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function categoryOf(m: NotificationItem): string {
  const txt = `${m.title || ''} ${m.content || ''} ${m.type || ''}`
  if (/回测|策略|backtest|strategy/i.test(txt)) return '回测'
  if (/因子|factor/i.test(txt)) return '因子'
  if (/调优|tuning/i.test(txt)) return '调优'
  if (/仿真|sim/i.test(txt)) return '仿真'
  return '系统'
}

export function NotificationsPage() {
  const { fetchGlobalStatus, pushToast } = useAppStore()
  const [items, setItems] = useState<NotificationItem[]>([])
  const [filter, setFilter] = useState<'all' | 'unread' | '回测' | '因子' | '调优' | '仿真' | '系统'>('all')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiRequest<{ items: NotificationItem[] }>(`${MSG_PREFIX}/getMessages?pageNo=1&pageSize=100`, { rawPath: true })
      setItems(res?.items || [])
    } catch {
      setItems([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const unreadCount = items.filter((m) => m.status === 'unread').length

  const markRead = async (m: NotificationItem) => {
    if (m.status === 'unread') {
      await apiRequest(`${MSG_PREFIX}/markRead`, { method: 'POST', body: { ids: [m.id] }, rawPath: true }).catch(() => {})
      setItems((prev) => prev.map((x) => (x.id === m.id ? { ...x, status: 'read' } : x)))
      fetchGlobalStatus()
    }
  }

  const markAllRead = async () => {
    await apiRequest(`${MSG_PREFIX}/markRead`, { method: 'POST', body: { ids: 'all' }, rawPath: true }).catch(() => {})
    setItems((prev) => prev.map((x) => ({ ...x, status: 'read' })))
    fetchGlobalStatus()
    pushToast({ title: '已全部标为已读', variant: 'success' })
  }

  const filtered = items.filter((m) => {
    if (filter === 'all') return true
    if (filter === 'unread') return m.status === 'unread'
    return categoryOf(m) === filter
  })

  const groups: { label: string; rows: NotificationItem[] }[] = []
  for (const m of filtered) {
    const label = dayGroupLabel(m.createdAt)
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.rows.push(m)
    else groups.push({ label, rows: [m] })
  }

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 border-b border-border px-4 py-3 sm:px-7 sm:py-4 shrink-0">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold tracking-[0.12em] uppercase text-muted-foreground">Activity & Alerts</div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">通知中心</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {unreadCount > 0 ? `当前有 ${unreadCount} 条未读通知 · ` : ''}策略回测、因子分析、参数调优与仿真状态变动将按天归档。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={load}>
            <Icon name="refresh" size={13} /> 刷新
          </Button>
          <Button size="sm" disabled={unreadCount === 0} onClick={markAllRead}>
            <Icon name="checkCircle" size={13} /> 全部标为已读
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-7 sm:py-5">
        <div className="mx-auto max-w-[920px] flex flex-col gap-4">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5 sm:flex-wrap">
            {(['all', 'unread', '回测', '因子', '调优', '仿真', '系统'] as const).map((tab) => {
              const label = tab === 'all' ? '全部' : tab === 'unread' ? `未读 (${unreadCount})` : tab
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={cn(
                    'h-7.5 px-3 rounded-lg border text-xs font-medium transition-all cursor-pointer shrink-0 whitespace-nowrap',
                    filter === tab
                      ? 'bg-primary text-primary-foreground border-primary shadow-2xs'
                      : 'bg-card text-muted-foreground border-border hover:border-primary/40 hover:text-foreground'
                  )}
                >
                  {label}
                </button>
              )
            })}
          </div>

          {loading ? (
            <div className="py-12 text-center text-xs text-muted-foreground">正在加载通知记录...</div>
          ) : groups.length === 0 ? (
            <Card>
              <EmptyState
                icon={<Icon name="bell" size={20} />}
                title={filter === 'unread' ? '没有未读通知' : '暂无相关通知'}
                description="任务运行完成或仿真状态变更时，系统会自动推送通知。"
              />
            </Card>
          ) : (
            <div className="flex flex-col gap-4">
              {groups.map((g) => (
                <section key={g.label} className="flex flex-col gap-2">
                  <div className="text-[11px] font-semibold tracking-wider uppercase text-muted-foreground px-1">
                    {g.label} ({g.rows.length})
                  </div>
                  <Card className="divide-y divide-border overflow-hidden">
                    {g.rows.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => markRead(m)}
                        className={cn(
                          'w-full text-left px-3.5 sm:px-4 py-3 sm:py-3.5 flex items-start gap-2.5 sm:gap-3 transition-colors cursor-pointer hover:bg-card-subtle',
                          m.status === 'unread' && 'bg-accent/35'
                        )}
                      >
                        <div className="mt-1.5 shrink-0">
                          <span
                            className={cn(
                              'block h-2 w-2 rounded-full',
                              m.status === 'unread' ? 'bg-primary' : 'bg-muted-foreground/25'
                            )}
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                              <span className="text-[13px] font-semibold text-foreground">{m.title}</span>
                              <Badge variant="neutral">{categoryOf(m)}</Badge>
                            </div>
                            <span className="text-[10.5px] sm:text-[11px] font-mono tabular-nums text-muted-foreground shrink-0 mt-0.5">
                              {fmtTime(m.createdAt)}
                            </span>
                          </div>
                          {m.content && (
                            <p className="text-xs text-muted-foreground mt-1 leading-relaxed break-words">{m.content}</p>
                          )}
                        </div>
                      </button>
                    ))}
                  </Card>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
