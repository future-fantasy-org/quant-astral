import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiRequest, MSG_PREFIX } from '@/lib/api'
import { fmtTime } from '@/lib/utils'
import { hasMenu, useAppStore } from '@/store/appStore'
import { Badge, Button, EmptyState, Input, KpiStrip } from '@/components/ui/primitives'
import { Dialog, DialogContent, SheetContent } from '@/components/ui/overlays'
import { Icon } from '@/components/ui/icons'
import type { NotificationItem } from '@/types/api'

export function GlobalModals() {
  const navigate = useNavigate()
  const {
    user,
    wallet,
    unreadCount,
    notifOpen,
    setNotifOpen,
    walletOpen,
    setWalletOpen,
    accountOpen,
    setAccountOpen,
    cmdOpen,
    setCmdOpen,
    fetchGlobalStatus,
    setAuth,
    logout,
    pushToast,
  } = useAppStore()

  const [messages, setMessages] = useState<NotificationItem[]>([])
  const [onlyUnread, setOnlyUnread] = useState(false)
  const [cmdQuery, setCmdQuery] = useState('')
  const [pwdOpen, setPwdOpen] = useState(false)
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [pwdSaving, setPwdSaving] = useState(false)

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!oldPwd || newPwd.length < 6) {
      pushToast({ title: '新密码长度至少为 6 位', variant: 'error' })
      return
    }
    setPwdSaving(true)
    try {
      const res = await apiRequest<{ token: string; user: import('@/types/api').UserInfo }>('/auth/change-password', {
        method: 'POST',
        body: { old_password: oldPwd, new_password: newPwd },
      })
      setAuth(res.token, res.user)
      setOldPwd('')
      setNewPwd('')
      setPwdOpen(false)
      pushToast({ title: '密码已修改，旧登录凭证已自动失效', variant: 'success' })
    } catch (err: any) {
      pushToast({ title: '修改密码失败', description: err.message, variant: 'error' })
    } finally {
      setPwdSaving(false)
    }
  }

  useEffect(() => {
    if (!notifOpen) return
    apiRequest<{ items: NotificationItem[] }>(`${MSG_PREFIX}/getMessages?pageNo=1&pageSize=30`, { rawPath: true })
      .then((res) => setMessages(res.items || []))
      .catch(() => {})
  }, [notifOpen])

  const markAllRead = async () => {
    try {
      await apiRequest(`${MSG_PREFIX}/markRead`, { method: 'POST', body: { ids: 'all' }, rawPath: true })
      setMessages((prev) => prev.map((m) => ({ ...m, status: 'read' })))
      fetchGlobalStatus()
      pushToast({ title: '已全部标记为已读', variant: 'success' })
    } catch {}
  }

  const markOneRead = async (m: NotificationItem) => {
    if (m.status !== 'unread') return
    try {
      await apiRequest(`${MSG_PREFIX}/markRead`, { method: 'POST', body: { ids: [m.id] }, rawPath: true })
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, status: 'read' } : x)))
      fetchGlobalStatus()
    } catch {}
  }

  const filteredMsgs = onlyUnread ? messages.filter((m) => m.status === 'unread') : messages

  const cmdItems = [
    { key: 'workbench', label: '对话工作台', sub: '自然语言量化研究与 Agent 编排', icon: 'chat' as const, to: '/' },
    { key: 'strategies', label: '策略库', sub: '股票 / 期货 / ETF 策略管理', icon: 'layers' as const, to: '/strategies' },
    { key: 'factors', label: '因子库', sub: '公式与 Python 因子检验实验室', icon: 'barChart' as const, to: '/factors' },
    { key: 'history', label: '运行历史', sub: '回测与因子运行快照追溯', icon: 'clock' as const, to: '/history' },
    { key: 'tuning', label: '调优任务', sub: '参数网格寻优与稳健性评估', icon: 'sliders' as const, to: '/tuning' },
    { key: 'simulation', label: '仿真盘', sub: '虚拟资金实时模拟运行', icon: 'monitor' as const, to: '/simulation' },
    { key: 'market', label: '星图行情', sub: 'akshare 真实行情 K 线与盘口', icon: 'trendUp' as const, to: '/market' },
    { key: 'admin', label: '系统管理', sub: '用户角色、菜单权限、算力调账与大模型配置', icon: 'shield' as const, to: '/admin' },
    { key: '', label: '算力中心', sub: '算力余额、消耗构成与账单明细', icon: 'zap' as const, to: '/compute' },
    { key: '', label: '通知中心', sub: '按天分组的回测、调优与仿真通知', icon: 'bell' as const, to: '/notifications' },
    { key: '', label: '工作台偏好设置', sub: '9 套外观主题、红绿涨跌配色与字号缩放', icon: 'settings' as const, to: '/settings' },
  ]
    .filter((it) => !it.key || hasMenu(user, it.key))
    .filter((it) => !cmdQuery.trim() || (it.label + it.sub).toLowerCase().includes(cmdQuery.toLowerCase()))

  return (
    <>
      {/* 1. Notification Sheet Drawer */}
      <Dialog open={notifOpen} onOpenChange={setNotifOpen}>
        <SheetContent title="通知中心" description={`当前未读 ${unreadCount} 条`}>
          <div className="flex items-center justify-between mb-3.5">
            <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border">
              <button
                type="button"
                onClick={() => setOnlyUnread(false)}
                className={`px-2.5 py-1 text-xs rounded-md cursor-pointer ${!onlyUnread ? 'bg-card font-medium shadow-2xs' : 'text-muted-foreground'}`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setOnlyUnread(true)}
                className={`px-2.5 py-1 text-xs rounded-md cursor-pointer ${onlyUnread ? 'bg-card font-medium shadow-2xs' : 'text-muted-foreground'}`}
              >
                未读 ({unreadCount})
              </button>
            </div>
            <Button variant="ghost" size="xs" onClick={markAllRead}>
              <Icon name="check" size={12} /> 全部已读
            </Button>
          </div>

          <div className="flex flex-col gap-2">
            {filteredMsgs.length === 0 ? (
              <EmptyState icon={<Icon name="bell" size={18} />} title="暂无通知" description="回测完成、调优结束与算力变动通知将显示在这里。" />
            ) : (
              filteredMsgs.map((m) => (
                <div
                  key={m.id}
                  onClick={() => markOneRead(m)}
                  className={`rounded-xl border p-3 cursor-pointer transition-colors hover:bg-card-subtle ${m.status === 'unread' ? 'border-primary/35 bg-card-subtle' : 'border-border bg-card'}`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[13px] font-medium flex items-center gap-1.5">
                      {m.status === 'unread' && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                      {m.title}
                    </span>
                    <span className="text-[11px] font-mono text-muted-foreground shrink-0">{fmtTime(m.createdAt)}</span>
                  </div>
                  <div className="text-xs text-muted-foreground leading-relaxed">{m.content}</div>
                </div>
              ))
            )}
          </div>
        </SheetContent>
      </Dialog>

      {/* 2. Compute Wallet Dialog */}
      <Dialog open={walletOpen} onOpenChange={setWalletOpen}>
        <DialogContent
          title={
            <>
              <Icon name="zap" size={16} className="text-brass" /> 算力配额与资源说明
            </>
          }
          size="md"
        >
          <div className="flex flex-col gap-4">
            <KpiStrip
              cols={3}
              className="grid-cols-1 sm:grid-cols-3"
              items={[
                {
                  label: '当前可用算力',
                  value: wallet ? wallet.computingPower.toLocaleString() : '—',
                  sub: '回测 50 / 分析 30 / LLM 5',
                  valueClass: 'text-brass',
                },
                { label: '赠送额度', value: wallet?.giftBalance?.toLocaleString() ?? '0', sub: '研究配额' },
                { label: '单次调优上限', value: '63 + 1', sub: '候选组合 + 基准' },
              ]}
            />
            <div className="rounded-xl border border-border bg-card-subtle p-3.5 text-xs text-muted-foreground leading-relaxed">
              每次策略回测扣减 <strong className="text-foreground font-mono">50</strong> 算力点，因子分析扣减{' '}
              <strong className="text-foreground font-mono">30</strong> 算力点，参数调优每候选扣减{' '}
              <strong className="text-foreground font-mono">20</strong> 点，LLM 对话编排扣减{' '}
              <strong className="text-foreground font-mono">5</strong> 点。
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setWalletOpen(false)
                  navigate('/compute')
                }}
              >
                查看算力账单明细 →
              </Button>
              <Button size="sm" onClick={() => setWalletOpen(false)}>
                关闭
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 3. Account & Permissions Dialog */}
      <Dialog open={accountOpen} onOpenChange={setAccountOpen}>
        <DialogContent
          title={
            <>
              <Icon name="user" size={16} /> 个人中心与账户权限
            </>
          }
          size="sm"
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3 rounded-xl border border-border bg-card-subtle p-3.5">
              <div className="h-10 w-10 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-semibold text-sm shrink-0">
                {(user?.display_name || user?.username || 'QA').slice(0, 2).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold truncate">{user?.display_name || user?.username || 'demo'}</div>
                <div className="text-xs text-muted-foreground font-mono truncate">@{user?.username || 'demo'} · {user?.id?.slice(0, 10) || 'demo'}</div>
              </div>
              <Badge variant={user?.role === 'admin' ? 'accent' : 'brass'} className="shrink-0">
                {user?.role === 'admin' ? '系统管理员' : user?.role_display_name || '普通用户'}
              </Badge>
            </div>

            <div className="flex flex-col divide-y divide-border text-xs">
              <div className="flex justify-between py-2.5">
                <span className="text-muted-foreground">菜单权限</span>
                <span className="font-mono font-medium">已授权 {user?.menus?.length ?? 7} 个功能菜单</span>
              </div>
              <div className="flex justify-between py-2.5">
                <span className="text-muted-foreground">行情数据源</span>
                <span className="font-medium">akshare 真实行情 + 确定性合成兜底</span>
              </div>
              <div className="flex justify-between py-2.5">
                <span className="text-muted-foreground">仿真盘上限</span>
                <span className="font-mono font-medium">5 个虚拟模拟账户</span>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card-subtle p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">账号安全 · 登录密码</span>
                <button
                  type="button"
                  onClick={() => setPwdOpen((v) => !v)}
                  className="text-xs text-primary hover:underline cursor-pointer"
                >
                  {pwdOpen ? '收起' : '修改密码'}
                </button>
              </div>
              {pwdOpen && (
                <form onSubmit={handleChangePassword} className="mt-2.5 flex flex-col gap-2">
                  <Input
                    type="password"
                    value={oldPwd}
                    onChange={(e) => setOldPwd(e.target.value)}
                    placeholder="当前密码"
                  />
                  <Input
                    type="password"
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    placeholder="新密码（至少 6 位）"
                  />
                  <Button type="submit" size="sm" disabled={pwdSaving}>
                    {pwdSaving ? '保存中...' : '确认修改密码'}
                  </Button>
                </form>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                variant="destructive-soft"
                size="sm"
                onClick={() => {
                  setAccountOpen(false)
                  logout()
                  navigate('/login')
                }}
              >
                <Icon name="logOut" size={13} /> 退出登录
              </Button>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setAccountOpen(false)
                    navigate('/settings')
                  }}
                >
                  工作台设置
                </Button>
                <Button size="sm" onClick={() => setAccountOpen(false)}>
                  完成
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 4. Cmd+K Quick Command Palette */}
      <Dialog open={cmdOpen} onOpenChange={(v) => { setCmdOpen(v); if (!v) setCmdQuery('') }}>
        <DialogContent size="sm" className="top-[14%] sm:top-[24%] translate-y-0 p-0">
          <div className="-mx-4 -my-3.5 sm:-mx-5 sm:-my-4 flex flex-col">
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-border">
              <Icon name="search" size={15} className="text-muted-foreground shrink-0" />
              <Input
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && cmdItems[0]) {
                    setCmdOpen(false)
                    navigate(cmdItems[0].to)
                  }
                }}
                placeholder="快速跳转模块、策略、因子或行情..."
                className="border-none shadow-none focus-visible:ring-0 h-7 px-0 bg-transparent"
                autoFocus
              />
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground shrink-0">
                ESC
              </kbd>
            </div>
            <div className="max-h-[320px] overflow-y-auto p-2 flex flex-col gap-0.5">
              {cmdItems.map((it) => (
                <button
                  key={it.to}
                  type="button"
                  onClick={() => {
                    setCmdOpen(false)
                    navigate(it.to)
                  }}
                  className="flex items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-accent transition-colors cursor-pointer min-w-0"
                >
                  <Icon name={it.icon} size={15} className="text-muted-foreground shrink-0" />
                  <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5 sm:gap-3">
                    <span className="text-[13px] font-medium shrink-0">{it.label}</span>
                    <span className="text-[11px] sm:text-[11.5px] text-muted-foreground truncate">{it.sub}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
