/*
 * 通知 —— 对齐 prototype/sol-6.2/app.js pages.notifications：
 * page-head（未读数副标题 + 全部标为已读）+ 全部/未读 tab + 通知卡列表（未读徽标/查看运行）。
 * 数据：GET /quantApi/systemMessage/getMessages?pageNo&pageSize；POST markRead {ids|[..]|'all'}；
 * 「查看运行」标已读后跳 /history；已读动作同步 store.unreadCount（侧栏徽标）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { refreshBadges } from '@/lib/badges'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/app'
import type { Page } from '@/types/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toast'

interface NoticeItem {
  id: string
  title: string
  content: string
  type: string
  status: string
  createdAt: string
}

const PAGE_SIZE = 20

export default function NotificationsPage() {
  const navigate = useNavigate()
  const unreadCount = useAppStore((s) => s.unreadCount)

  const [tab, setTab] = useState<'all' | 'unread'>('all')
  const [items, setItems] = useState<NoticeItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [markingAll, setMarkingAll] = useState(false)
  const reqId = useRef(0)

  const load = useCallback(async (pageNo: number) => {
    const id = ++reqId.current
    pageNo === 1 ? setLoading(true) : setLoadingMore(true)
    setError(null)
    try {
      const data = await api.get<Page<NoticeItem>>('/quantApi/systemMessage/getMessages', {
        pageNo,
        pageSize: PAGE_SIZE,
      })
      if (id !== reqId.current) return
      setItems((prev) => (pageNo === 1 ? data.items : [...prev, ...data.items]))
      setTotal(data.total)
    } catch (err) {
      if (id !== reqId.current) return
      setError(err as Error)
    } finally {
      if (id === reqId.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [])

  useEffect(() => {
    void load(1)
    // 进入页面即校准未读徽标（标题副文案与侧栏一致）
    void refreshBadges()
  }, [load])

  const markRead = async (ids: string[] | 'all') => {
    await api.post('/quantApi/systemMessage/markRead', { ids })
    await refreshBadges() // 同步侧栏/标题未读徽标
  }

  const markAll = async () => {
    setMarkingAll(true)
    try {
      await markRead('all')
      setItems((prev) => prev.map((n) => ({ ...n, status: 'read' })))
      toast.success('已全部标为已读')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setMarkingAll(false)
    }
  }

  /** 查看运行：单条标已读 → 运行历史（原型 notice-open 行为） */
  const openRun = async (notice: NoticeItem) => {
    if (notice.status === 'unread') {
      setItems((prev) => prev.map((n) => (n.id === notice.id ? { ...n, status: 'read' } : n)))
      try {
        await markRead([notice.id])
      } catch {
        /* 已读失败不阻断跳转 */
      }
    }
    navigate('/history')
  }

  const visible = tab === 'unread' ? items.filter((n) => n.status === 'unread') : items

  return (
    <article className="page h-full overflow-auto rounded-panel border border-line bg-paper">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-[25px] pt-[23px] pb-[19px]">
        <div>
          <h1>通知</h1>
          <p className="mt-1 text-muted">
            {unreadCount ? `${unreadCount} 条未读通知` : '研究任务与算力动态'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={markingAll || unreadCount === 0} onClick={() => void markAll()}>
            {markingAll ? '处理中…' : '全部标为已读'}
          </Button>
        </div>
      </header>

      <div className="grid gap-3.5 px-[25px] py-[21px]">
        <div className="tabs flex flex-wrap items-center gap-[5px]">
          {(
            [
              ['all', '全部'],
              ['unread', '未读'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={tab === value}
              onClick={() => setTab(value)}
              className={cn(
                'cursor-pointer rounded-[7px] border border-transparent bg-transparent px-[11px] py-1.5 font-semibold text-muted hover:bg-soft',
                tab === value && 'bg-tint text-accent-strong',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <Card className="grid gap-3.5">
          {loading ? (
            <div className="grid gap-4 p-1">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="grid gap-2">
                  <Skeleton className="h-5 w-1/2" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-3.5 w-32" />
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-2 px-3.5 py-10 text-center text-muted">
              <h3 className="text-ink">加载失败</h3>
              <p className="text-sm">{error.message}</p>
              <Button onClick={() => void load(1)}>重试</Button>
            </div>
          ) : visible.length === 0 ? (
            <p className="px-3.5 py-8 text-center text-muted">
              {tab === 'unread' ? '没有未读通知' : '暂无通知'}
            </p>
          ) : (
            visible.map((notice) => {
              const unread = notice.status === 'unread'
              return (
                <article
                  key={notice.id}
                  className="flex flex-wrap items-center justify-between gap-2 [&+&]:border-t [&+&]:border-line [&+&]:pt-3"
                >
                  <div className="min-w-0">
                    <h3 className="flex flex-wrap items-center gap-2">
                      {notice.title}
                      {unread && <Badge tone="accent">未读</Badge>}
                    </h3>
                    <p className="mt-0.5 text-muted">{notice.content}</p>
                    <small className="text-muted">{formatDateTime(notice.createdAt)}</small>
                  </div>
                  <Button variant="link" onClick={() => void openRun(notice)}>
                    查看运行
                  </Button>
                </article>
              )
            })
          )}

          {!loading && !error && items.length < total && (
            <div className="flex justify-center">
              <Button disabled={loadingMore} onClick={() => void load(Math.floor(items.length / PAGE_SIZE) + 1)}>
                {loadingMore ? '加载中…' : `加载更多（${items.length}/${total}）`}
              </Button>
            </div>
          )}
        </Card>
      </div>
    </article>
  )
}
