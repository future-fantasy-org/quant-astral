/*
 * AppShell —— 应用外壳（对齐 prototype/sol-6.2/app.js navHTML）：
 * brand(mark) / 工作台组（对话工作台+新增会话）/ 会话列表（置顶小标·selected·⋯菜单）/
 * 研究模块六项 / 账户组四项（通知未读徽标、算力余额）/ 已归档会话折叠区 / nav-footer。
 * 收起为图标栏。数据源：/chat/conversations、systemMessage/summary、userWallet/myWallet。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { Icon, Mark } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/lib/format'
import { refreshBadges } from '@/lib/badges'
import { useAppStore } from '@/store/app'
import type { Conversation, Page } from '@/types/api'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogActions, DialogContent } from '@/components/ui/dialog'
import { Dropdown, DropdownContent, DropdownItem, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'
import { TooltipProvider, Tip } from '@/components/ui/tooltip'

const RESEARCH_NAV = [
  { to: '/strategies', label: '策略库', icon: 'layers' },
  { to: '/factors', label: '因子库', icon: 'bars' },
  { to: '/history', label: '运行历史', icon: 'clock' },
  { to: '/tuning', label: '调优任务', icon: 'tune' },
  { to: '/simulation', label: '仿真盘', icon: 'play' },
  { to: '/market', label: 'Qube 行情', icon: 'chart' },
]

function NavItem({
  to,
  label,
  icon,
  collapsed,
  badge,
  trailing,
  onClick,
}: {
  to: string
  label: string
  icon: string
  collapsed?: boolean
  badge?: React.ReactNode
  trailing?: React.ReactNode
  onClick?: () => void
}) {
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={collapsed ? label : undefined}
        className={cn(
          'flex min-h-[37px] w-full min-w-0 cursor-pointer items-center gap-[10px] rounded-lg border-0 bg-transparent px-[9px] py-[8px] text-left hover:bg-[var(--nav-hover)]',
          collapsed && 'justify-center px-0',
        )}
      >
        <Icon name={icon} className="text-[var(--nav-icon)]" />
        {!collapsed && <span className="truncate">{label}</span>}
        {!collapsed && badge}
      </button>
    )
  }
  return (
    <NavLink
      to={to}
      title={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          'flex min-h-[37px] w-full min-w-0 items-center gap-[10px] rounded-lg border-0 bg-transparent px-[9px] py-[8px] text-left hover:bg-[var(--nav-hover)]',
          isActive && 'bg-[var(--nav-active)] font-semibold text-accent-strong [&>svg]:text-accent',
          collapsed && 'justify-center px-0',
        )
      }
    >
      <Icon name={icon} className="text-[var(--nav-icon)]" />
      {!collapsed && <span className="truncate">{label}</span>}
      {!collapsed && badge}
      {!collapsed && trailing}
    </NavLink>
  )
}

export function AppShell() {
  const navigate = useNavigate()
  const token = useAppStore((s) => s.token)
  const user = useAppStore((s) => s.user)
  const collapsed = useAppStore((s) => s.navCollapsed)
  const setCollapsed = useAppStore((s) => s.setNavCollapsed)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const setActiveConversation = useAppStore((s) => s.setActiveConversation)
  const conversationsVersion = useAppStore((s) => s.conversationsVersion)
  const unreadCount = useAppStore((s) => s.unreadCount)
  const credits = useAppStore((s) => s.credits)

  const [conversations, setConversations] = useState<Conversation[]>([])
  const [archived, setArchived] = useState<Conversation[]>([])
  const [showArchived, setShowArchived] = useState(false)
  const [loading, setLoading] = useState(true)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [renaming, setRenaming] = useState<Conversation | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleting, setDeleting] = useState<Conversation | null>(null)

  const loadConversations = useCallback(async () => {
    if (!token) return
    setLoading(true)
    try {
      const [active, gone] = await Promise.all([
        api.get<Page<Conversation>>('/chat/conversations', { archived: false, limit: 50 }),
        api.get<Page<Conversation>>('/chat/conversations', { archived: true, limit: 50 }),
      ])
      setConversations([...active.items].sort((a, b) => Number(b.pinned) - Number(a.pinned)))
      setArchived(gone.items)
    } catch {
      /* 侧栏静默失败，不打断页面 */
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    void loadConversations()
  }, [loadConversations, conversationsVersion])

  useEffect(() => {
    void refreshBadges()
    const timer = window.setInterval(() => void refreshBadges(), 60_000)
    const onFocus = () => void refreshBadges()
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  const sortedConversations = useMemo(() => conversations, [conversations])

  // ---- 会话操作 ----
  const patchConversation = async (id: string, patch: Record<string, unknown>, message?: string) => {
    try {
      await api.patch(`/chat/conversations/${id}`, patch)
      await loadConversations()
      if (message) toast.success(message)
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  const openConversation = (id: string) => {
    setActiveConversation(id)
    setMobileOpen(false)
    navigate('/')
  }

  const newConversation = () => {
    setActiveConversation(null)
    setMobileOpen(false)
    navigate('/')
  }

  const deleteConversation = async (conv: Conversation) => {
    try {
      await api.del(`/chat/conversations/${conv.id}`)
      setDeleting(null)
      if (activeConversationId === conv.id) setActiveConversation(null)
      await loadConversations()
      toast.success('会话已删除')
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  const sidebar = (
    <div className={cn('flex h-full min-h-0 min-w-0 flex-col', collapsed ? 'px-0.5' : 'pr-[5px] pl-0.5')}>
      <button
        type="button"
        onClick={newConversation}
        className={cn(
          'flex items-center gap-[10px] border-0 bg-transparent px-[9px] pt-[10px] pb-[22px] text-left text-[1.37rem] font-[750] tracking-[-0.045em] text-ink',
          collapsed && 'justify-center px-0',
        )}
        title="QuantAstral"
      >
        <Mark size={32} className="text-accent" />
        {!collapsed && <span>QuantAstral</span>}
      </button>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* 工作台组 */}
        <nav className="grid gap-[3px] pb-2" aria-label="工作台">
          <NavItem
            to="/"
            label="对话工作台"
            icon="chat"
            collapsed={collapsed}
            onClick={() => {
              setMobileOpen(false)
              navigate('/')
            }}
          />
          <NavItem to="#" label="新增会话" icon="plus" collapsed={collapsed} onClick={newConversation} />
        </nav>

        {/* 会话列表 */}
        <section className="border-t border-line pt-[11px] pb-[9px]">
          {!collapsed && <div className="nav-label px-[9px] pb-[3px] text-[0.8rem] text-muted">会话列表</div>}
          {loading ? (
            <div className="grid gap-[6px] px-[8px] py-[8px]">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-8 animate-pulse rounded-lg bg-soft" />
              ))}
            </div>
          ) : sortedConversations.length ? (
            <div className="grid gap-[3px]">
              {sortedConversations.map((conv) => {
                const selected = activeConversationId === conv.id
                return (
                  <div key={conv.id} className="group relative flex min-w-0 items-center">
                    <button
                      type="button"
                      onClick={() => openConversation(conv.id)}
                      title={conv.title}
                      className={cn(
                        'flex min-h-[34px] w-full min-w-0 cursor-pointer items-center gap-[10px] rounded-lg border-0 bg-transparent py-[7px] pr-[28px] pl-[9px] text-left text-[0.9rem] hover:bg-[var(--nav-hover)]',
                        selected && 'font-semibold text-accent-strong',
                        collapsed && 'justify-center px-0 pr-0',
                      )}
                    >
                      <Icon name="chat" size={15} className="text-[var(--nav-icon)]" />
                      {!collapsed && <span className="truncate">{conv.title}</span>}
                    </button>
                    {!collapsed && conv.pinned && (
                      <small className="pointer-events-none absolute right-8 text-[0.7rem] text-muted">置顶</small>
                    )}
                    {!collapsed && conv.unread > 0 && (
                      <span className="pointer-events-none absolute right-8">
                        <Badge tone="accent">{conv.unread}</Badge>
                      </span>
                    )}
                    {!collapsed && (
                      <Dropdown>
                        <DropdownTrigger asChild>
                          <button
                            type="button"
                            aria-label={`${conv.title} 的会话选项`}
                            className="absolute right-[3px] rounded-[5px] border-0 bg-transparent p-[3px] text-muted opacity-0 group-hover:opacity-100 hover:bg-[var(--nav-hover)] focus-visible:opacity-100"
                          >
                            <Icon name="more" size={15} />
                          </button>
                        </DropdownTrigger>
                        <DropdownContent>
                          <DropdownItem onSelect={() => void patchConversation(conv.id, { pinned: !conv.pinned })}>
                            <Icon name="check" size={14} />
                            {conv.pinned ? '取消置顶' : '置顶'}
                          </DropdownItem>
                          <DropdownItem
                            onSelect={() => {
                              setRenaming(conv)
                              setRenameValue(conv.title)
                            }}
                          >
                            <Icon name="edit" size={14} />
                            重命名
                          </DropdownItem>
                          <DropdownItem
                            onSelect={() =>
                              void patchConversation(conv.id, { archived: true }, '会话已归档')
                            }
                          >
                            <Icon name="panel" size={14} />
                            归档
                          </DropdownItem>
                          <DropdownSeparator />
                          <DropdownItem className="text-negative" onSelect={() => setDeleting(conv)}>
                            <Icon name="close" size={14} />
                            删除会话
                          </DropdownItem>
                        </DropdownContent>
                      </Dropdown>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            !collapsed && (
              <p className="px-[9px] py-[8px] text-xs text-muted">
                暂无会话
                <br />
                {formatDateTime(null)}
              </p>
            )
          )}
        </section>

        {/* 已归档会话折叠区 */}
        {!collapsed && archived.length > 0 && (
          <section className="border-t border-line pt-[11px] pb-[9px]">
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="flex w-full cursor-pointer items-center gap-[6px] border-0 bg-transparent px-[9px] py-[4px] text-left text-[0.8rem] text-muted"
            >
              <Icon name={showArchived ? 'down' : 'right'} size={13} />
              已归档会话（{archived.length}）
            </button>
            {showArchived && (
              <div className="mt-1 grid gap-[3px]">
                {archived.map((conv) => (
                  <div key={conv.id} className="group relative flex min-w-0 items-center">
                    <span className="flex min-h-[34px] w-full min-w-0 items-center gap-[10px] rounded-lg py-[7px] pr-[28px] pl-[9px] text-[0.9rem] text-muted">
                      <Icon name="chat" size={15} />
                      <span className="truncate">{conv.title}</span>
                    </span>
                    <Dropdown>
                      <DropdownTrigger asChild>
                        <button
                          type="button"
                          aria-label={`${conv.title} 的归档选项`}
                          className="absolute right-[3px] rounded-[5px] border-0 bg-transparent p-[3px] text-muted opacity-0 group-hover:opacity-100 hover:bg-[var(--nav-hover)]"
                        >
                          <Icon name="more" size={15} />
                        </button>
                      </DropdownTrigger>
                      <DropdownContent>
                        <DropdownItem
                          onSelect={() =>
                            void patchConversation(conv.id, { archived: false }, '会话已恢复')
                          }
                        >
                          <Icon name="check" size={14} />
                          恢复会话
                        </DropdownItem>
                        <DropdownSeparator />
                        <DropdownItem className="text-negative" onSelect={() => setDeleting(conv)}>
                          <Icon name="close" size={14} />
                          彻底删除
                        </DropdownItem>
                      </DropdownContent>
                    </Dropdown>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 研究模块 */}
        <nav className={'mt-2.5 grid gap-[3px] border-t border-line pt-[11px] pb-[9px]'} aria-label="研究模块">
          {RESEARCH_NAV.map((item) => (
            <NavItem key={item.to} {...item} collapsed={collapsed} />
          ))}
        </nav>
      </div>

      {/* 账户组 + footer */}
      <nav className="mt-auto grid gap-[3px] border-t border-line pt-[11px] pb-[9px]" aria-label="账户">
        <NavItem
          to="/notifications"
          label="通知"
          icon="bell"
          collapsed={collapsed}
          badge={unreadCount > 0 ? <Badge tone="accent" className="ml-auto">{unreadCount}</Badge> : undefined}
        />
        <NavItem
          to="/credits"
          label="算力"
          icon="bolt"
          collapsed={collapsed}
          badge={
            credits != null ? (
              <span className="ml-auto text-xs text-muted tnum">{credits.toLocaleString('zh-CN')}</span>
            ) : undefined
          }
        />
        <NavItem to="/settings" label="设置" icon="settings" collapsed={collapsed} />
        <NavItem to="/profile" label="个人中心" icon="user" collapsed={collapsed} />
      </nav>

      <div
        className={cn(
          'nav-footer flex items-center justify-between gap-[6px] px-[9px] py-[5px] text-[0.76rem] text-muted',
          collapsed && 'justify-center px-0',
        )}
      >
        {collapsed ? (
          <Tip label={user?.username ?? 'demo'}>
            <span className="grid h-6 w-6 place-items-center rounded-md bg-tint text-[0.7rem] font-bold text-accent-strong">
              {(user?.username ?? 'Q').slice(0, 1).toUpperCase()}
            </span>
          </Tip>
        ) : (
          <>
            <span className="truncate">{user?.username ?? '未登录'}</span>
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent text-muted underline"
              onClick={() => {
                useAppStore.getState().logout()
                navigate('/login')
              }}
            >
              退出
            </button>
          </>
        )}
      </div>
    </div>
  )

  return (
    <TooltipProvider delayDuration={300}>
      <div className="grid h-dvh grid-rows-[48px_minmax(0,1fr)] gap-0 p-0 min-[851px]:grid-cols-[clamp(185px,14.6vw,228px)_minmax(0,1fr)] min-[851px]:grid-rows-1 min-[851px]:gap-[10px] min-[851px]:p-[12px] min-[851px]:max-[1100px]:grid-cols-[170px_minmax(0,1fr)] max-[850px]:block max-[850px]:h-[calc(100dvh-48px)] max-[850px]:px-[8px] max-[850px]:pb-[8px] max-[850px]:pt-0">
        {/* 移动端顶栏 */}
        <header className="flex items-center justify-between border-b border-line px-[9px] py-[5px] min-[851px]:hidden">
          <button
            type="button"
            aria-label="菜单"
            className="cursor-pointer border-0 bg-transparent text-xl"
            onClick={() => setMobileOpen(true)}
          >
            ☰
          </button>
          <b className="tracking-tight">QuantAstral</b>
          <Button variant="ghost" size="icon" aria-label="收起或展开导航" onClick={() => setCollapsed(!collapsed)}>
            <Icon name="panel" />
          </Button>
        </header>

        {/* 桌面侧栏 */}
        <aside className="hidden min-h-0 min-[851px]:block" aria-label="导航">
          {sidebar}
        </aside>

        {/* 移动端抽屉 */}
        {mobileOpen && (
          <div className="fixed inset-0 z-30 min-[851px]:hidden" role="dialog">
            <div className="absolute inset-0 bg-[#19133425]" onClick={() => setMobileOpen(false)} />
            <div className="absolute top-0 bottom-0 left-0 w-[min(228px,85vw)] bg-canvas p-[10px] shadow-[7px_0_30px_#19133425]">
              {sidebar}
            </div>
          </div>
        )}

        {/* 收起按钮（桌面） */}
        <button
          type="button"
          aria-label={collapsed ? '展开导航' : '收起导航'}
          onClick={() => setCollapsed(!collapsed)}
          className={cn(
            'fixed top-4 z-20 hidden h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-line bg-paper text-muted shadow-panel min-[851px]:flex',
            collapsed
              ? 'left-14'
              : 'left-[calc(clamp(185px,14.6vw,228px)+2px)] min-[851px]:max-[1100px]:left-[173px]',
          )}
          style={{ transition: 'left .15s' }}
        >
          <Icon name={collapsed ? 'right' : 'right'} size={13} className={collapsed ? '' : 'rotate-180'} />
        </button>

        <main className="min-h-0 min-w-0 outline-none max-[850px]:h-full">
          <Outlet />
        </main>
      </div>

      {/* 重命名弹窗（desk.js session-menu：会话名称 + 置顶/删除/保存） */}
      <Dialog open={renaming != null} onOpenChange={(open) => !open && setRenaming(null)}>
        {renaming && (
          <DialogContent title="会话管理">
            <form
              className="stack grid gap-[14px]"
              onSubmit={(e) => {
                e.preventDefault()
                const name = renameValue.trim()
                if (!name || !renaming) return
                setRenaming(null)
                void patchConversation(renaming.id, { title: name }, '会话已重命名')
              }}
            >
              <label className="field grid gap-[6px] text-[0.91rem]">
                会话名称
                <Input
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  maxLength={40}
                  required
                />
              </label>
              <DialogActions>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void patchConversation(renaming.id, { pinned: !renaming.pinned })}
                >
                  {renaming.pinned ? '取消置顶' : '置顶'}
                </Button>
                <Button type="button" variant="danger" onClick={() => setDeleting(renaming)}>
                  删除会话
                </Button>
                <Button type="submit" variant="primary">
                  保存
                </Button>
              </DialogActions>
            </form>
          </DialogContent>
        )}
      </Dialog>

      {/* 删除确认（desk.js delete-session：消息将移除；已提交的研究运行仍可在运行历史中查看） */}
      <Dialog open={deleting != null} onOpenChange={(open) => !open && setDeleting(null)}>
        {deleting && (
          <DialogContent title={archived.some((c) => c.id === deleting.id) ? '彻底删除会话' : '删除会话'}>
            <p className="text-muted">
              {archived.some((c) => c.id === deleting.id)
                ? '该会话的消息将移除，归档会话删除后不可恢复。'
                : '该会话的消息将移除。已提交的研究运行仍可在运行历史中查看。'}
            </p>
            <DialogActions className="mt-[16px]">
              <Button type="button" variant="ghost" onClick={() => setDeleting(null)}>
                取消
              </Button>
              <Button type="button" variant="danger" onClick={() => void deleteConversation(deleting)}>
                确认删除
              </Button>
            </DialogActions>
          </DialogContent>
        )}
      </Dialog>
    </TooltipProvider>
  )
}
