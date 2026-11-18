import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CheckCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import type { NotificationItem } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { fmtDateTime } from '@/lib/format'

export default function NotificationsPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState<NotificationItem[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [onlyUnread, setOnlyUnread] = useState(false)
  const [pageNo, setPageNo] = useState(1)

  const load = useCallback(async () => {
    setError(null)
    try {
      const data = await api.get<{ items: NotificationItem[] }>('/pandaApi/systemMessage/getMessages', { pageNo, pageSize: 20 })
      setItems(data.items)
    } catch (e) {
      setError(e)
    }
  }, [pageNo])

  useEffect(() => {
    void load()
  }, [load])

  const unread = (items ?? []).filter((n) => n.status !== 'read').length
  const list = onlyUnread ? (items ?? []).filter((n) => n.status !== 'read') : (items ?? [])

  const markAll = async () => {
    try {
      await api.post('/pandaApi/systemMessage/markRead', { ids: 'all' })
      setItems((prev) => prev?.map((n) => ({ ...n, status: 'read' })) ?? null)
      useApp.getState().setUnread(0)
      toast.success('已全部标记为已读')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const openOne = async (n: NotificationItem) => {
    if (n.status !== 'read') {
      try {
        await api.post('/pandaApi/systemMessage/markRead', { ids: [n.id] })
        setItems((prev) => prev?.map((x) => (x.id === n.id ? { ...x, status: 'read' } : x)) ?? null)
        useApp.setState((s) => ({ unread: Math.max(0, s.unread - 1) }))
      } catch {
        /* 打开优先 */
      }
    }
    navigate('/history')
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader
        title="通知"
        description={unread ? `${unread} 条未读通知` : '研究任务与算力动态'}
        actions={
          <Button variant="outline" size="sm" onClick={() => void markAll()} disabled={!items?.length || unread === 0}>
            <CheckCheck size={14} /> 全部标为已读
          </Button>
        }
      />
      <div className="mb-3 flex gap-1">
        {([false, true] as const).map((only) => (
          <button
            key={String(only)}
            onClick={() => setOnlyUnread(only)}
            aria-pressed={onlyUnread === only}
            className={cn(
              'rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors',
              onlyUnread === only ? 'bg-accent-tint text-accent-strong' : 'text-muted hover:bg-surface-3 hover:text-ink',
            )}
          >
            {only ? '未读' : '全部'}
          </button>
        ))}
      </div>
      <div className="rounded-2xl border border-line bg-surface">
        {error ? (
          <ErrorPane error={error} onRetry={load} />
        ) : items == null ? (
          <LoadingPane />
        ) : list.length === 0 ? (
          <EmptyPane title={onlyUnread ? '没有未读通知' : '暂无通知'} hint="任务完成、取消或算力扣费后这里会出现消息" />
        ) : (
          <ul className="divide-y divide-line p-2">
            {list.map((n) => (
              <li key={n.id} className="flex items-start justify-between gap-3 px-3 py-3.5">
                <div className="min-w-0">
                  <h3 className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-ink">
                    {n.title}
                    {n.status !== 'read' && <Badge>未读</Badge>}
                  </h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted">{n.content}</p>
                  <p className="mt-1 text-[11px] text-muted/70">{fmtDateTime(n.createdAt)}</p>
                </div>
                <Button variant="link" size="xs" className="shrink-0" onClick={() => void openOne(n)}>
                  查看运行
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {items != null && items.length > 0 && (
        <div className="pt-2 text-center">
          <Button variant="ghost" size="sm" onClick={() => setPageNo((p) => p + 1)}>
            加载更多
          </Button>
        </div>
      )}
    </div>
  )
}
