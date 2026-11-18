import { useCallback, useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Bell, Boxes, ChartCandlestick, ChevronLeft, ChevronRight, Cpu, User,
  FileClock, FlaskConical, History, MoreHorizontal, Pencil, Pin, PinOff, Settings,
  SlidersHorizontal, Trash2, MessageSquarePlus, Archive, ArchiveRestore, ChevronDown,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useApp } from '@/store/app'
import { api } from '@/lib/api'
import type { Conversation, NotificationItem, Page, Wallet } from '@/types/api'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { fmtDateTime } from '@/lib/format'

const NAV_ITEMS = [
  { to: '/strategies', label: '策略库', icon: Boxes },
  { to: '/factors', label: '因子库', icon: FlaskConical },
  { to: '/history', label: '运行历史', icon: History },
  { to: '/tuning', label: '调优任务', icon: SlidersHorizontal },
  { to: '/simulation', label: '仿真盘', icon: FileClock },
  { to: '/market', label: '行情', icon: ChartCandlestick },
]

function bumpConvs() {
  useApp.getState().bumpConversations()
}
export { bumpConvs }

function ConversationRow({ conv, collapsed = false }: { conv: Conversation; collapsed?: boolean }) {
  const navigate = useNavigate()
  const location = useLocation()
  const active = useApp((s) => s.activeConversationId) === conv.id && location.pathname === '/'
  const [renaming, setRenaming] = useState(false)
  const [title, setTitle] = useState(conv.title)

  const pin = async () => {
    try {
      await api.patch(`/chat/conversations/${conv.id}`, { pinned: !conv.pinned })
      bumpConvs()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const rename = async () => {
    if (!title.trim()) return
    try {
      await api.patch(`/chat/conversations/${conv.id}`, { title: title.trim() })
      setRenaming(false)
      bumpConvs()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const archive = async () => {
    try {
      await api.patch(`/chat/conversations/${conv.id}`, { archived: true })
      toast.success('会话已归档')
      bumpConvs()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const remove = async () => {
    if (!window.confirm(`删除会话「${conv.title}」？\n该会话及其消息将被移除，已生成的策略/因子资产保留。`)) return
    try {
      await api.del(`/chat/conversations/${conv.id}`)
      if (active) {
        useApp.getState().setActiveConversation(null)
        navigate('/', { replace: true })
      }
      bumpConvs()
      toast.success('会话已删除')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  if (collapsed) {
    return (
      <button
        onClick={() => {
          useApp.getState().setActiveConversation(conv.id)
          navigate('/')
        }}
        title={conv.title}
        aria-label={`打开会话 ${conv.title}`}
        className={cn('grid size-9 shrink-0 place-items-center rounded-lg text-[13px] font-medium', active ? 'bg-accent-tint text-accent-strong' : 'text-muted hover:bg-surface-3')}
      >
        {conv.title.slice(0, 1)}
      </button>
    )
  }

  return (
    <li className="group/row relative flex items-center">
      {renaming ? (
        <div className="flex w-full gap-1 p-0.5">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') void rename()
              if (e.key === 'Escape') setRenaming(false)
            }}
          />
          <Button size="iconSm" variant="default" aria-label="保存名称" onClick={() => void rename()}>
            确定
          </Button>
        </div>
      ) : (
        <>
          <button
            onClick={() => {
              useApp.getState().setActiveConversation(conv.id)
              navigate('/')
            }}
            title={conv.title}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pl-2.5 pr-8 text-left text-[13px] transition-colors',
              active ? 'bg-nav-active font-medium text-accent-strong' : 'text-muted hover:bg-nav-hover hover:text-ink',
            )}
          >
            {conv.pinned && <Pin size={11} className="shrink-0 text-accent" />}
            <span className="truncate">{conv.title}</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="iconSm"
                aria-label={`会话 ${conv.title} 的更多操作`}
                className="absolute right-1 opacity-55 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => void pin()}>
                {conv.pinned ? <PinOff /> : <Pin />}
                {conv.pinned ? '取消置顶' : '置顶'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                <Pencil /> 重命名
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void archive()}>
                <Archive /> 归档会话
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-down" onSelect={() => void remove()}>
                <Trash2 /> 删除会话
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </li>
  )
}

function NotificationPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [items, setItems] = useState<NotificationItem[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [pageNo, setPageNo] = useState(1)

  const load = useCallback(async () => {
    setError(null)
    try {
      const data = await api.get<{ items: NotificationItem[] }>('/pandaApi/systemMessage/getMessages', { pageNo, pageSize: 15 })
      setItems(data.items)
    } catch (e) {
      setError(e)
    }
  }, [pageNo])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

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

  const markOne = async (id: string) => {
    try {
      await api.post('/pandaApi/systemMessage/markRead', { ids: [id] })
      setItems((prev) => prev?.map((n) => (n.id === id ? { ...n, status: 'read' } : n)) ?? null)
      useApp.setState((s) => ({ unread: Math.max(0, s.unread - 1) }))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(30rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>通知</DialogTitle>
          <DialogDescription>任务完成、取消与算力扣费消息</DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[55dvh] overflow-y-auto p-0">
          {error ? (
            <ErrorPane error={error} onRetry={load} />
          ) : items == null ? (
            <LoadingPane />
          ) : items.length === 0 ? (
            <EmptyPane title="暂无通知" hint="任务完成或取消后这里会出现消息" />
          ) : (
            <ul className="divide-y divide-line">
              {items.map((n) => (
                <li key={n.id} className={cn('flex items-start gap-2.5 px-5 py-3', n.status !== 'read' && 'bg-accent-tint/40')}>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-ink">{n.title}</p>
                    <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted">{n.content}</p>
                    <p className="mt-1 text-[11px] text-muted/80">{fmtDateTime(n.createdAt)}</p>
                  </div>
                  {n.status !== 'read' && (
                    <Button variant="ghost" size="xs" onClick={() => void markOne(n.id)}>
                      已读
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
        <DialogFooter className="justify-between">
          <Button variant="ghost" size="sm" onClick={() => setPageNo((p) => p + 1)} disabled={!items?.length}>
            加载更多
          </Button>
          <Button variant="outline" size="sm" onClick={() => void markAll()}>
            全部已读
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AppShell() {
  const collapsed = useApp((s) => s.sidebarCollapsed)
  const toggleSidebar = useApp((s) => s.toggleSidebar)
  const unread = useApp((s) => s.unread)
  const user = useApp((s) => s.user)
  const [convs, setConvs] = useState<Conversation[] | null>(null)
  const [convError, setConvError] = useState<unknown>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [archived, setArchived] = useState<Conversation[] | null>(null)
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const convVersionSub = useApp((s) => s.conversationsVersion)
  const navigate = useNavigate()

  const refreshSide = useCallback(async () => {
    setConvError(null)
    try {
      const [page, summary, wl] = await Promise.all([
        api.get<Page<Conversation>>('/chat/conversations', { offset: 0, limit: 50, archived: false }),
        api.get<{ unreadCount: number }>('/pandaApi/systemMessage/summary').catch(() => null),
        api.get<Wallet>('/pandaApi/userWallet/myWallet').catch(() => null),
      ])
      setConvs(page.items)
      if (summary) useApp.getState().setUnread(summary.unreadCount)
      if (wl) setWallet(wl)
    } catch (e) {
      setConvError(e)
    }
  }, [])

  useEffect(() => {
    void refreshSide()
    const t = setInterval(() => void refreshSide(), 60_000)
    return () => clearInterval(t)
  }, [refreshSide, convVersionSub])

  useEffect(() => {
    if (!showArchived) return
    api.get<Page<Conversation>>('/chat/conversations', { offset: 0, limit: 100, archived: true })
      .then((p2) => setArchived(p2.items))
      .catch(() => setArchived([]))
  }, [showArchived, convVersionSub])

  const restoreConv = async (id: string) => {
    try {
      await api.patch(`/chat/conversations/${id}`, { archived: false })
      useApp.getState().bumpConversations()
      setShowArchived(true)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const deleteConvForever = async (c: Conversation) => {
    if (!window.confirm(`彻底删除会话「${c.title}」？该操作不可恢复。`)) return
    try {
      await api.del(`/chat/conversations/${c.id}`)
      useApp.getState().bumpConversations()
      setArchived((prev) => (prev ?? []).filter((x) => x.id !== c.id))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const pinned = (convs ?? []).filter((c) => c.pinned)
  const rest = (convs ?? []).filter((c) => !c.pinned)

  return (
    <div className="flex h-dvh gap-2.5 p-2.5">
      <aside
        className={cn(
          'flex min-h-0 shrink-0 flex-col rounded-panel border border-line bg-surface transition-[width] duration-200',
          collapsed ? 'w-14 items-center gap-1 px-1.5 py-3' : 'w-56 p-2.5',
        )}
      >
        {/* 品牌 + 新建 */}
        <button
          onClick={() => {
            useApp.getState().setActiveConversation(null)
            navigate('/')
          }}
          className={cn('flex items-center gap-2.5 rounded-xl px-2 py-2 text-left', collapsed && 'justify-center px-0')}
          aria-label="QuantAstral 工作台"
        >
          <img src="/logo.svg" alt="" className="size-8 shrink-0" />
          {!collapsed && (
            <span className="text-[17px] font-bold tracking-tight text-ink">
              Quant<span className="text-accent">Astral</span>
            </span>
          )}
        </button>

        <Button
          variant="secondary"
          className={cn('mt-3', collapsed && 'px-0')}
          onClick={() => {
            useApp.getState().setActiveConversation(null)
            navigate('/')
          }}
          title="新建会话"
          aria-label="新建会话"
        >
          <MessageSquarePlus />
          {!collapsed && '新建会话'}
        </Button>

        {/* 会话列表 */}
        {!collapsed && (
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
            <p className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted/70">会话</p>
            {convError ? (
              <div className="px-2.5 py-3 text-xs text-down">
                会话加载失败
                <Button variant="link" size="xs" onClick={() => void refreshSide()}>
                  重试
                </Button>
              </div>
            ) : convs == null ? (
              <div className="space-y-1.5 px-2.5 py-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-6 animate-pulse rounded-lg bg-surface-3" />
                ))}
              </div>
            ) : convs.length === 0 ? (
              <p className="px-2.5 py-3 text-xs leading-relaxed text-muted">暂无历史会话，点击「新建会话」或在工作台直接描述想法。</p>
            ) : (
              <>
                {pinned.length > 0 && <ul className="grid gap-0.5">{pinned.map((c) => <ConversationRow key={c.id} conv={c} />)}</ul>}
                {pinned.length > 0 && rest.length > 0 && <div className="my-1.5 h-px bg-line" />}
                <ul className="grid gap-0.5">{rest.map((c) => <ConversationRow key={c.id} conv={c} />)}</ul>
              </>
            )}
            <div className="mt-2 border-t border-line pt-1">
              <button
                type="button"
                className="flex w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-muted transition-colors hover:bg-surface-3 hover:text-fg"
                aria-expanded={showArchived}
                onClick={() => setShowArchived((v) => !v)}
              >
                {showArchived ? <ChevronDown className="size-3.5 rotate-180 transition-transform" /> : <ChevronDown className="size-3.5 transition-transform" />}
                <Archive className="size-3.5" />
                已归档会话{archived ? `（${archived.length}）` : ''}
              </button>
              {showArchived && (
                <ul className="grid gap-0.5 py-1">
                  {archived == null ? (
                    <li className="px-2.5 py-1.5 text-xs text-muted">加载中…</li>
                  ) : archived.length === 0 ? (
                    <li className="px-2.5 py-1.5 text-xs text-muted">暂无归档会话</li>
                  ) : (
                    archived.map((c) => (
                      <li key={c.id} className="group/arc flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-surface-3">
                        <span className="min-w-0 flex-1 truncate text-xs text-muted" title={c.title}>{c.title}</span>
                        <button type="button" aria-label={`恢复会话 ${c.title}`} title="恢复到会话列表"
                          className="rounded p-1 text-muted opacity-0 transition-opacity hover:text-fg group-hover/arc:opacity-100 focus-visible:opacity-100"
                          onClick={() => void restoreConv(c.id)}>
                          <ArchiveRestore className="size-3.5" />
                        </button>
                        <button type="button" aria-label={`彻底删除会话 ${c.title}`} title="彻底删除"
                          className="rounded p-1 text-muted opacity-0 transition-opacity hover:text-down group-hover/arc:opacity-100 focus-visible:opacity-100"
                          onClick={() => void deleteConvForever(c)}>
                          <Trash2 className="size-3.5" />
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              )}
            </div>
          </div>
        )}
        {collapsed && <div className="min-h-0 flex-1 overflow-y-auto" />}

        {/* 模块导航 */}
        <nav className={cn('grid gap-0.5 border-t border-line pt-2', collapsed && 'place-items-center w-full')}>
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              title={item.label}
              aria-label={item.label}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted transition-colors hover:text-ink',
                  isActive ? 'bg-nav-active text-accent-strong' : 'hover:bg-nav-hover',
                  collapsed && 'w-9 justify-center px-0',
                )
              }
            >
              <item.icon size={17} className="shrink-0" />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </NavLink>
          ))}
        </nav>

        {/* 收起 + 底部全局入口 */}
        <div className={cn('mt-2 grid gap-0.5 border-t border-line pt-2', collapsed && 'place-items-center w-full')}>
          <button
            onClick={toggleSidebar}
            className={cn('flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-muted hover:bg-surface-3 hover:text-ink', collapsed && 'w-9 justify-center px-0')}
            aria-label={collapsed ? '展开导航' : '收起导航'}
          >
            {collapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
            {!collapsed && '收起'}
          </button>
          <NavLink
            to="/notifications"
            title="通知"
            aria-label={`通知${unread > 0 ? `，${unread} 条未读` : ''}`}
            className={({ isActive }) =>
              cn(
                'relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted hover:text-ink',
                isActive ? 'bg-nav-active text-accent-strong' : 'hover:bg-nav-hover',
                collapsed && 'w-9 justify-center px-0',
              )
            }
          >
            <Bell size={17} />
            {!collapsed && <span className="flex-1 text-left">通知</span>}
            {unread > 0 && (
              <span className={cn('tnum grid h-4 min-w-4 place-items-center rounded-full bg-accent-tint px-1 text-[10px] font-semibold text-accent-strong', collapsed && 'absolute right-0 top-1 bg-down text-white')}>
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </NavLink>
          <NavLink
            to="/credits"
            title="算力"
            aria-label="算力"
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted hover:text-ink',
                isActive ? 'bg-nav-active text-accent-strong' : 'hover:bg-nav-hover',
                collapsed && 'w-9 justify-center px-0',
              )
            }
          >
            <Cpu size={17} />
            {!collapsed && (
              <span className="tnum flex-1 text-left">{wallet ? wallet.computingPower.toLocaleString() : '算力'}</span>
            )}
          </NavLink>
          <NavLink
            to="/settings"
            title="设置"
            aria-label="设置"
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted hover:text-ink',
                isActive ? 'bg-nav-active text-accent-strong' : 'hover:bg-nav-hover',
                collapsed && 'w-9 justify-center px-0',
              )
            }
          >
            <Settings size={17} />
            {!collapsed && '设置'}
          </NavLink>
          <NavLink
            to="/profile"
            title="个人中心"
            aria-label="个人中心"
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted hover:text-ink',
                isActive ? 'bg-nav-active text-accent-strong' : 'hover:bg-nav-hover',
                collapsed && 'w-9 justify-center px-0',
              )
            }
          >
            <User size={17} />
            {!collapsed && (user?.username ?? '个人中心')}
          </NavLink>
        </div>
      </aside>

      <main className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-panel border border-line bg-surface">
        <Outlet />
      </main>

      <NotificationPanel open={notifOpen} onOpenChange={setNotifOpen} />
    </div>
  )
}
