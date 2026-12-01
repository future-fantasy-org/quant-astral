import React, { useEffect, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { apiRequest } from '@/lib/api'
import { cn, fmtTime } from '@/lib/utils'
import { hasMenu, useAppStore } from '@/store/appStore'
import { BrandLogo, Icon, type IconName } from '@/components/ui/icons'
import { Button, Input } from '@/components/ui/primitives'
import {
  Dialog,
  DialogContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  QuickTooltip,
  SheetContent,
  ToastViewport,
} from '@/components/ui/overlays'
import { GlobalModals } from './GlobalModals'
import type { Conversation } from '@/types/api'

const MODULES: { key: string; path: string; match: string[]; label: string; icon: IconName }[] = [
  { key: 'strategies', path: '/strategies', match: ['/strategies'], label: '策略库', icon: 'layers' },
  { key: 'factors', path: '/factors', match: ['/factors'], label: '因子库', icon: 'barChart' },
  { key: 'history', path: '/history', match: ['/history'], label: '运行历史', icon: 'clock' },
  { key: 'tuning', path: '/tuning', match: ['/tuning'], label: '调优任务', icon: 'sliders' },
  { key: 'simulation', path: '/simulation', match: ['/simulation'], label: '仿真盘', icon: 'monitor' },
  { key: 'market', path: '/market', match: ['/market'], label: '星图行情', icon: 'trendUp' },
  { key: 'admin', path: '/admin', match: ['/admin'], label: '系统管理', icon: 'shield' },
]

export function AppShell() {
  const navigate = useNavigate()
  const location = useLocation()
  const {
    user,
    refreshMe,
    prefs,
    updatePrefs,
    conversations,
    activeConvId,
    setActiveConvId,
    fetchConversations,
    fetchGlobalStatus,
    unreadCount,
    wallet,
    sidebarStats,
    setAccountOpen,
    setCmdOpen,
    pushToast,
  } = useAppStore()

  const [renameTarget, setRenameTarget] = useState<Conversation | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const convRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    refreshMe()
    fetchConversations()
    fetchGlobalStatus()
    const iv = setInterval(() => {
      refreshMe()
      fetchGlobalStatus()
    }, 30000)
    return () => clearInterval(iv)
  }, [refreshMe, fetchConversations, fetchGlobalStatus])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setCmdOpen])

  useEffect(() => {
    setMobileNavOpen(false)
  }, [location.pathname])

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)')
    const onChange = () => {
      if (mq.matches) setMobileNavOpen(false)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const collapsed = prefs.sidebarCollapsed
  const convCollapsed = prefs.convListCollapsed
  const sortedConvs = [...conversations].sort((a, b) => Number(b.pinned) - Number(a.pinned))

  const handleNewChat = () => {
    setActiveConvId(null)
    setMobileNavOpen(false)
    navigate('/')
  }

  const handlePin = async (c: Conversation) => {
    try {
      await apiRequest(`/chat/conversations/${c.id}`, { method: 'PATCH', body: { pinned: !c.pinned } })
      await fetchConversations()
    } catch (err: any) {
      pushToast({ title: '操作失败', description: err.message, variant: 'error' })
    }
  }

  const handleRenameSubmit = async () => {
    if (!renameTarget || !renameVal.trim()) return
    try {
      await apiRequest(`/chat/conversations/${renameTarget.id}`, {
        method: 'PATCH',
        body: { title: renameVal.trim() },
      })
      setRenameTarget(null)
      await fetchConversations()
      pushToast({ title: '会话已重命名', variant: 'success' })
    } catch (err: any) {
      pushToast({ title: '重命名失败', description: err.message, variant: 'error' })
    }
  }

  const handleDelete = async (c: Conversation) => {
    try {
      await apiRequest(`/chat/conversations/${c.id}`, { method: 'DELETE' })
      if (activeConvId === c.id) setActiveConvId(null)
      await fetchConversations()
      pushToast({ title: '会话已删除', description: '关联策略与运行记录仍保留在资产库中' })
    } catch (err: any) {
      pushToast({ title: '删除失败', description: err.message, variant: 'error' })
    }
  }

  const startResizeConv = (e: React.MouseEvent) => {
    e.preventDefault()
    const startY = e.clientY
    const startH = convRef.current?.getBoundingClientRect().height || prefs.convHeight
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(96, Math.min(window.innerHeight * 0.5, startH + (ev.clientY - startY)))
      if (convRef.current) convRef.current.style.height = `${next}px`
    }
    const onUp = () => {
      const finalH = Math.round(convRef.current?.getBoundingClientRect().height || prefs.convHeight)
      updatePrefs({ convHeight: finalH })
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const isWorkbench = location.pathname === '/'

  const mobilePageTitle = (() => {
    if (isWorkbench) return '对话工作台'
    const mod = MODULES.find((m) => m.match.some((p) => location.pathname.startsWith(p)))
    if (mod) return mod.label
    if (location.pathname.startsWith('/compute')) return '算力中心'
    if (location.pathname.startsWith('/notifications')) return '通知中心'
    if (location.pathname.startsWith('/settings')) return '工作台设置'
    return 'QuantAstral'
  })()

  const renderRailBtn = (label: string, node: React.ReactNode) =>
    collapsed ? <QuickTooltip label={label}>{node}</QuickTooltip> : node

  const renderConvItems = (closeDrawerOnSelect = false) =>
    sortedConvs.length === 0 ? (
      <div className="px-2 py-4 text-[11.5px] text-muted-foreground text-center">暂无历史会话</div>
    ) : (
      sortedConvs.map((c) => {
        const isSel = isWorkbench && activeConvId === c.id
        return (
          <div
            key={c.id}
            onClick={() => {
              setActiveConvId(c.id)
              if (closeDrawerOnSelect) setMobileNavOpen(false)
              navigate('/')
            }}
            className={cn(
              'group flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer transition-colors',
              isSel
                ? 'bg-card text-foreground shadow-2xs border border-border'
                : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground border border-transparent'
            )}
          >
            <Icon name="chat" size={13} className={cn(isSel ? 'text-primary' : 'text-muted-foreground/70')} />
            <div className="min-w-0 flex-1">
              <div className={cn('text-xs truncate', isSel ? 'font-medium' : 'font-normal')}>
                {c.title || '新研究会话'}
              </div>
              <div className="flex items-center gap-1 text-[10px] text-muted-foreground font-mono tabular-nums">
                {c.pinned && <Icon name="pin" size={9} className="text-brass" />}
                <span>{fmtTime(c.last_message_at)}</span>
              </div>
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  onClick={(e) => e.stopPropagation()}
                  aria-label="会话更多操作"
                  className="h-5.5 w-5.5 rounded-md inline-flex items-center justify-center opacity-100 md:opacity-0 md:group-hover:opacity-100 data-[state=open]:opacity-100 hover:bg-foreground/[0.07] text-muted-foreground cursor-pointer"
                >
                  <Icon name="moreH" size={13} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => handlePin(c)}>
                  <Icon name="pin" size={13} />
                  <span>{c.pinned ? '取消置顶' : '置顶会话'}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setRenameTarget(c)
                    setRenameVal(c.title)
                  }}
                >
                  <Icon name="edit" size={13} />
                  <span>重命名</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem danger onSelect={() => handleDelete(c)}>
                  <Icon name="trash" size={13} />
                  <span>删除会话</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )
      })
    )

  const renderModuleItems = (isCollapsed: boolean, closeDrawerOnSelect = false) =>
    MODULES.filter((m) => hasMenu(user, m.key)).map((m) => {
      const active = m.match.some((p) => location.pathname.startsWith(p))
      const badgeNode = (() => {
        if (m.path === '/strategies' && sidebarStats.strategies > 0) {
          return <span className={cn('ml-auto font-mono tabular-nums text-[10.5px]', active ? 'opacity-85' : 'text-muted-foreground')}>{sidebarStats.strategies}</span>
        }
        if (m.path === '/factors' && sidebarStats.factors > 0) {
          return <span className={cn('ml-auto font-mono tabular-nums text-[10.5px]', active ? 'opacity-85' : 'text-muted-foreground')}>{sidebarStats.factors}</span>
        }
        if (m.path === '/history' && sidebarStats.runningRuns > 0) {
          return <span className="ml-auto h-2 w-2 rounded-full bg-primary animate-pulse" title="有运行中的回测" />
        }
        if (m.path === '/tuning' && sidebarStats.runningTuning > 0) {
          return <span className="ml-auto h-2 w-2 rounded-full bg-primary animate-pulse" title="有运行中的调优" />
        }
        if (m.path === '/simulation' && sidebarStats.runningSim > 0) {
          return (
            <span className={cn('ml-auto inline-flex items-center gap-1 font-mono tabular-nums text-[10.5px]', active ? 'text-primary-foreground' : 'text-ok')}>
              <span className="h-1.5 w-1.5 rounded-full bg-ok animate-pulse" />
              {sidebarStats.runningSim}
            </span>
          )
        }
        return null
      })()
      const btn = (
        <button
          type="button"
          onClick={() => {
            if (closeDrawerOnSelect) setMobileNavOpen(false)
            navigate(m.path)
          }}
          className={cn(
            'flex h-8.5 items-center gap-2.5 rounded-lg text-[13px] font-medium transition-colors cursor-pointer',
            isCollapsed ? 'w-10 mx-auto justify-center' : 'w-full px-2.5',
            active
              ? 'bg-primary text-primary-foreground shadow-xs'
              : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
          )}
        >
          <Icon name={m.icon} size={16} />
          {!isCollapsed && <span className="truncate">{m.label}</span>}
          {!isCollapsed && badgeNode}
        </button>
      )
      return (
        <React.Fragment key={m.path}>
          {isCollapsed ? <QuickTooltip label={m.label}>{btn}</QuickTooltip> : btn}
        </React.Fragment>
      )
    })

  return (
    <div className="flex flex-col md:flex-row h-app w-full overflow-hidden bg-background md:bg-sidebar text-foreground">
      {/* Mobile Top Global Header (< 768px) */}
      <header className="flex md:hidden items-center justify-between gap-2 border-b border-border bg-card px-3 h-12 shrink-0 pt-safe z-20">
        <div className="flex items-center gap-2 min-w-0">
          <Button
            variant="ghost"
            size="icon"
            aria-label="打开导航菜单"
            onClick={() => setMobileNavOpen(true)}
            className="h-8 w-8"
          >
            <Icon name="menu" size={17} />
          </Button>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-1.5 min-w-0 cursor-pointer"
          >
            <BrandLogo size={22} />
            <span className="text-[13.5px] font-semibold tracking-tight truncate">{mobilePageTitle}</span>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isWorkbench && hasMenu(user, 'workbench') && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="新增会话"
              onClick={handleNewChat}
              className="h-8 w-8"
            >
              <Icon name="plus" size={16} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="快捷指令"
            onClick={() => setCmdOpen(true)}
            className="h-8 w-8"
          >
            <Icon name="search" size={15} />
          </Button>
          <button
            type="button"
            aria-label="算力中心"
            onClick={() => navigate('/compute')}
            className="inline-flex h-7 items-center gap-1 rounded-full bg-brass-soft px-2 font-mono tabular-nums text-[11px] font-medium text-brass cursor-pointer"
          >
            <Icon name="zap" size={12} />
            <span>{wallet ? wallet.computingPower.toLocaleString() : '—'}</span>
          </button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`通知中心 (${unreadCount})`}
            onClick={() => navigate('/notifications')}
            className="relative h-8 w-8"
          >
            <Icon name="bell" size={15} />
            {unreadCount > 0 && (
              <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-destructive" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="个人中心"
            onClick={() => setAccountOpen(true)}
            className="h-8 w-8"
          >
            <Icon name="user" size={15} />
          </Button>
        </div>
      </header>

      {/* Desktop Left Navigation Sidebar (>= 768px) */}
      <nav
        aria-label="主导航"
        className={cn(
          'hidden md:flex h-full flex-col bg-sidebar select-none shrink-0 transition-[width] duration-200 ease-out z-20',
          collapsed ? 'w-16 min-w-[64px]' : 'w-[248px]'
        )}
      >
        {/* Brand Header */}
        <div
          className={cn(
            'flex h-14 items-center shrink-0',
            collapsed ? 'justify-center px-2' : 'justify-between px-3.5'
          )}
        >
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2.5 min-w-0 cursor-pointer text-left"
          >
            <BrandLogo size={28} />
            {!collapsed && (
              <div className="flex flex-col min-w-0">
                <span className="text-[15px] font-semibold tracking-tight leading-tight">QuantAstral</span>
                <span className="text-[9.5px] font-medium tracking-[0.14em] uppercase text-muted-foreground leading-tight">
                  QUANT RESEARCH
                </span>
              </div>
            )}
          </button>

          {!collapsed && (
            <div className="flex items-center gap-0.5 shrink-0">
              <Button variant="ghost" size="icon" onClick={() => setCmdOpen(true)} title="快捷指令 (⌘K)">
                <Icon name="search" size={14} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => updatePrefs({ sidebarCollapsed: true })}
                title="收起侧边栏"
              >
                <Icon name="panelLeft" size={15} />
              </Button>
            </div>
          )}
        </div>

        {/* Primary Workbench + New Conversation */}
        {hasMenu(user, 'workbench') && (
          <div className="flex flex-col gap-1.5 px-2.5 pb-2 shrink-0">
            {renderRailBtn(
              '对话工作台',
              <button
                type="button"
                onClick={() => navigate('/')}
                className={cn(
                  'flex h-8.5 items-center gap-2.5 rounded-lg text-[13px] font-medium transition-colors cursor-pointer',
                  collapsed ? 'w-10 mx-auto justify-center' : 'w-full px-2.5',
                  isWorkbench
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
                )}
              >
                <Icon name="chat" size={16} />
                {!collapsed && <span>对话工作台</span>}
              </button>
            )}

            {renderRailBtn(
              '新增会话',
              <button
                type="button"
                onClick={handleNewChat}
                className={cn(
                  'flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-card text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-primary/40 hover:text-primary cursor-pointer',
                  collapsed ? 'w-10 mx-auto' : 'w-full px-2.5'
                )}
              >
                <Icon name="plus" size={14} />
                {!collapsed && <span>新增会话</span>}
              </button>
            )}
          </div>
        )}

        {/* Collapsible & Resizable Conversation List */}
        {!collapsed && hasMenu(user, 'workbench') && (
          <>
            <div
              ref={convRef}
              style={convCollapsed ? undefined : { height: prefs.convHeight }}
              className={cn(
                'flex flex-col px-2.5 overflow-hidden shrink-0',
                convCollapsed ? 'h-auto py-0.5' : 'min-h-[96px] max-h-[50vh] py-1'
              )}
            >
              <button
                type="button"
                onClick={() => updatePrefs({ convListCollapsed: !convCollapsed })}
                aria-expanded={!convCollapsed}
                className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Icon
                    name="chevronDown"
                    size={12}
                    className={cn('transition-transform duration-150', convCollapsed && '-rotate-90')}
                  />
                  <span>会话列表</span>
                </span>
                <span className="font-mono tabular-nums">{sortedConvs.length}</span>
              </button>

              {!convCollapsed && (
                <div className="flex-1 overflow-y-auto mt-1 flex flex-col gap-0.5 pr-0.5">
                  {renderConvItems(false)}
                </div>
              )}
            </div>

            {/* Draggable Horizontal Divider */}
            {convCollapsed ? (
              <div className="mx-3 my-1.5 h-px bg-border shrink-0" />
            ) : (
              <div
                onMouseDown={startResizeConv}
                onDoubleClick={() => updatePrefs({ convHeight: 236 })}
                role="separator"
                aria-orientation="horizontal"
                title="拖动调整高度，双击恢复默认"
                className="group mx-3 h-2.5 flex items-center justify-center cursor-row-resize shrink-0"
              >
                <div className="h-px w-full bg-border group-hover:h-0.5 group-hover:bg-primary/40 transition-all" />
              </div>
            )}
          </>
        )}

        {/* Core Research & Management Modules */}
        <div className={cn('flex flex-1 flex-col gap-0.5 px-2.5 py-1 min-h-0', collapsed ? 'overflow-visible' : 'overflow-y-auto')}>
          {renderModuleItems(collapsed, false)}
        </div>

        {/* Global Footer */}
        <div className="flex flex-col gap-0.5 border-t border-border px-2.5 py-2 shrink-0">
          {collapsed &&
            renderRailBtn(
              '展开侧边栏',
              <button
                type="button"
                aria-label="展开侧边栏"
                onClick={() => updatePrefs({ sidebarCollapsed: false })}
                className="flex h-8 w-10 mx-auto items-center justify-center rounded-lg text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer"
              >
                <Icon name="panelLeft" size={15} />
              </button>
            )}

          {renderRailBtn(
            `通知中心 (${unreadCount})`,
            <button
              type="button"
              onClick={() => navigate('/notifications')}
              className={cn(
                'relative flex h-8 items-center gap-2.5 rounded-lg text-xs transition-colors cursor-pointer',
                collapsed ? 'w-10 mx-auto justify-center' : 'w-full px-2.5',
                location.pathname === '/notifications'
                  ? 'bg-card text-foreground shadow-2xs font-medium'
                  : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
              )}
            >
              <Icon name="bell" size={15} />
              {!collapsed && <span>通知</span>}
              {unreadCount > 0 && (
                <span
                  className={cn(
                    'rounded-full bg-destructive text-white font-mono tabular-nums font-semibold flex items-center justify-center',
                    collapsed ? 'absolute top-1.5 right-2 h-2 w-2 text-[0px]' : 'ml-auto min-w-[18px] h-4 px-1.5 text-[10px]'
                  )}
                >
                  {unreadCount}
                </span>
              )}
            </button>
          )}

          {renderRailBtn(
            `算力余额 ${wallet ? wallet.computingPower.toLocaleString() : '—'}`,
            <button
              type="button"
              onClick={() => navigate('/compute')}
              className={cn(
                'flex h-8 items-center gap-2.5 rounded-lg text-xs transition-colors cursor-pointer',
                collapsed ? 'w-10 mx-auto justify-center' : 'w-full px-2.5',
                location.pathname === '/compute'
                  ? 'bg-card text-foreground shadow-2xs font-medium'
                  : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
              )}
            >
              <Icon name="zap" size={15} />
              {!collapsed && (
                <>
                  <span>算力</span>
                  <span className="ml-auto rounded-full bg-brass-soft px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-brass">
                    {wallet ? wallet.computingPower.toLocaleString() : '—'}
                  </span>
                </>
              )}
            </button>
          )}

          {renderRailBtn(
            '工作台设置',
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className={cn(
                'flex h-8 items-center gap-2.5 rounded-lg text-xs transition-colors cursor-pointer',
                collapsed ? 'w-10 mx-auto justify-center' : 'w-full px-2.5',
                location.pathname === '/settings'
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
              )}
            >
              <Icon name="settings" size={15} />
              {!collapsed && <span>设置</span>}
            </button>
          )}

          {renderRailBtn(
            '个人中心',
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              className={cn(
                'flex h-8 items-center gap-2.5 rounded-lg text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer',
                collapsed ? 'w-10 mx-auto justify-center' : 'w-full px-2.5'
              )}
            >
              <Icon name="user" size={15} />
              {!collapsed && (
                <>
                  <span className="truncate">{user?.display_name || user?.username || '个人中心'}</span>
                  <span className="ml-auto text-[10.5px] text-muted-foreground">
                    {user?.role === 'admin' ? '管理员' : user?.role_display_name || '普通用户'}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      </nav>

      {/* Mobile Left Navigation Drawer (< 768px) */}
      <Dialog open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent
          side="left"
          className="w-[82vw] max-w-[296px] bg-sidebar"
          title={
            <span className="flex items-center gap-2.5">
              <BrandLogo size={24} />
              <span className="flex flex-col text-left">
                <span className="text-[14px] font-semibold tracking-tight leading-tight">QuantAstral</span>
                <span className="text-[9px] font-medium tracking-[0.14em] uppercase text-muted-foreground leading-tight">
                  QUANT RESEARCH
                </span>
              </span>
            </span>
          }
        >
          <div className="flex flex-col gap-3 min-h-full">
            {hasMenu(user, 'workbench') && (
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false)
                    navigate('/')
                  }}
                  className={cn(
                    'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors cursor-pointer',
                    isWorkbench
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
                  )}
                >
                  <Icon name="chat" size={16} />
                  <span>对话工作台</span>
                </button>
                <button
                  type="button"
                  onClick={handleNewChat}
                  className="flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-primary/40 hover:text-primary cursor-pointer"
                >
                  <Icon name="plus" size={14} />
                  <span>新增会话</span>
                </button>
              </div>
            )}

            {hasMenu(user, 'workbench') && (
              <div className="flex flex-col gap-1 border-y border-border py-2.5">
                <div className="flex items-center justify-between px-1.5 text-[11px] font-semibold text-muted-foreground">
                  <span>会话列表</span>
                  <span className="font-mono tabular-nums">{sortedConvs.length}</span>
                </div>
                <div className="max-h-[210px] overflow-y-auto flex flex-col gap-0.5 pr-0.5">
                  {renderConvItems(true)}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-0.5">
              {renderModuleItems(false, true)}
            </div>

            <div className="mt-auto pt-2.5 border-t border-border flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false)
                  navigate('/notifications')
                }}
                className={cn(
                  'flex h-8.5 items-center gap-2.5 rounded-lg px-2.5 text-xs transition-colors cursor-pointer',
                  location.pathname === '/notifications'
                    ? 'bg-card text-foreground shadow-2xs font-medium'
                    : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
                )}
              >
                <Icon name="bell" size={15} />
                <span>通知中心</span>
                {unreadCount > 0 && (
                  <span className="ml-auto rounded-full bg-destructive text-white font-mono tabular-nums font-semibold min-w-[18px] h-4 px-1.5 text-[10px] flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false)
                  navigate('/compute')
                }}
                className={cn(
                  'flex h-8.5 items-center gap-2.5 rounded-lg px-2.5 text-xs transition-colors cursor-pointer',
                  location.pathname === '/compute'
                    ? 'bg-card text-foreground shadow-2xs font-medium'
                    : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
                )}
              >
                <Icon name="zap" size={15} />
                <span>算力中心</span>
                <span className="ml-auto rounded-full bg-brass-soft px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-brass">
                  {wallet ? wallet.computingPower.toLocaleString() : '—'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false)
                  navigate('/settings')
                }}
                className={cn(
                  'flex h-8.5 items-center gap-2.5 rounded-lg px-2.5 text-xs transition-colors cursor-pointer',
                  location.pathname === '/settings'
                    ? 'bg-card text-foreground shadow-2xs font-medium'
                    : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'
                )}
              >
                <Icon name="settings" size={15} />
                <span>工作台设置</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false)
                  setAccountOpen(true)
                }}
                className="flex h-8.5 items-center gap-2.5 rounded-lg px-2.5 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground transition-colors cursor-pointer"
              >
                <Icon name="user" size={15} />
                <span className="truncate">{user?.display_name || user?.username || '个人中心'}</span>
                <span className="ml-auto text-[10.5px] text-muted-foreground">
                  {user?.role === 'admin' ? '管理员' : user?.role_display_name || '普通用户'}
                </span>
              </button>
            </div>
          </div>
        </SheetContent>
      </Dialog>

      {/* Main Content Area — Inset Sheet Workspace on Desktop, Full-Bleed on Mobile */}
      <main className="flex-1 min-w-0 min-h-0 p-0 md:p-2 md:pl-0 bg-background md:bg-sidebar overflow-hidden">
        <div className="h-full w-full flex flex-col overflow-hidden md:rounded-2xl md:border md:border-border bg-background md:shadow-xs">
          <Outlet />
        </div>
      </main>

      {/* Rename Conversation Dialog */}
      <Dialog open={!!renameTarget} onOpenChange={(v) => !v && setRenameTarget(null)}>
        <DialogContent title="重命名会话" size="sm">
          <div className="flex flex-col gap-3">
            <Input
              value={renameVal}
              onChange={(e) => setRenameVal(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleRenameSubmit()}
              placeholder="输入新的会话标题..."
              autoFocus
            />
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={() => setRenameTarget(null)}>
                取消
              </Button>
              <Button size="sm" onClick={handleRenameSubmit}>
                保存
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <GlobalModals />
      <ToastViewport />
    </div>
  )
}
