import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiRequest } from '@/lib/api'
import { cn, fmtPct, fmtTime, signColor } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, EmptyState, Input, KpiStrip, MarketBadge, Textarea } from '@/components/ui/primitives'
import {
  Dialog,
  DialogContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/overlays'
import { DistributionSpark, Sparkline } from '@/components/charts/Charts'
import type { FactorCard, PageResult } from '@/types/api'

export function FactorsPage() {
  const navigate = useNavigate()
  const { pushToast, setActiveConvId, fetchConversations, fetchGlobalStatus } = useAppStore()
  const [items, setItems] = useState<FactorCard[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [market, setMarket] = useState<'all' | 'stock' | 'futures'>('all')
  const [search, setSearch] = useState('')
  const [viewMode, setViewMode] = useState<'table' | 'grid'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'grid' : 'table'
  )

  const [createMarket, setCreateMarket] = useState<'stock' | 'futures' | null>(null)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [delTarget, setDelTarget] = useState<FactorCard | null>(null)
  const [delConfirmName, setDelConfirmName] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const p = new URLSearchParams({ limit: '60' })
      if (market !== 'all') p.set('market', market)
      if (search.trim()) p.set('q', search.trim())
      const res = await apiRequest<PageResult<FactorCard>>(`/factor/page?${p}`)
      setItems(res.items || [])
      setTotal(res.total || 0)
    } catch (err: any) {
      pushToast({ title: '加载因子库失败', description: err.message, variant: 'error' })
    } finally {
      setLoading(false)
    }
  }, [market, search, pushToast])

  useEffect(() => {
    load()
  }, [load])

  const handleCreate = async () => {
    if (!createMarket || !newName.trim()) {
      pushToast({ title: '请填写因子名称', variant: 'warning' })
      return
    }
    try {
      const res = await apiRequest<{ id: string }>('/factor', {
        method: 'POST',
        body: { name: newName.trim(), description: newDesc.trim() || '新建量化因子', market: createMarket },
      })
      setCreateMarket(null)
      setNewName('')
      setNewDesc('')
      fetchGlobalStatus()
      pushToast({ title: '因子已创建', variant: 'success' })
      navigate(`/factors/${res.id}`)
    } catch (err: any) {
      pushToast({ title: '创建失败', description: err.message, variant: 'error' })
    }
  }

  const handleQuickOptimize = async (f: FactorCard) => {
    try {
      const res = await apiRequest<{ conversation_id: string }>(`/factor/${f.id}/ai-optimize`, { method: 'POST' })
      await fetchConversations()
      setActiveConvId(res.conversation_id)
      pushToast({ title: `已启动 AI 因子优化 · ${f.name}`, variant: 'success' })
      navigate('/')
    } catch (err: any) {
      pushToast({ title: '启动 AI 优化失败', description: err.message, variant: 'error' })
    }
  }

  const handleDelete = async () => {
    if (!delTarget || delConfirmName.trim() !== delTarget.name) return
    try {
      await apiRequest(`/factor/${delTarget.id}?confirm_name=${encodeURIComponent(delTarget.name)}`, { method: 'DELETE' })
      setDelTarget(null)
      setDelConfirmName('')
      pushToast({ title: '因子已删除' })
      load()
      fetchGlobalStatus()
    } catch (err: any) {
      pushToast({ title: '删除失败', description: err.message, variant: 'error' })
    }
  }

  const stockCnt = items.filter((f) => f.market === 'stock').length
  const futCnt = items.filter((f) => f.market === 'futures').length
  const withIc = items.filter((f) => f.last_run_summary?.ic_mean != null)
  const avgIc = withIc.length ? withIc.reduce((a, b) => a + (b.last_run_summary?.ic_mean || 0), 0) / withIc.length : null
  const avgIr = withIc.length ? withIc.reduce((a, b) => a + (b.last_run_summary?.icir || 0), 0) / withIc.length : null

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-3 sm:gap-4 border-b border-border px-4 py-3 sm:px-7 sm:py-4 shrink-0">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold tracking-[0.12em] uppercase text-muted-foreground">Factor Lab & Library</div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">因子库</h1>
          <p className="text-xs text-muted-foreground mt-0.5">支持表达式公式与 Python Factor 类定义，执行 IC / Rank IC、衰减与分层验证，并一键转策略。</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm">
                <Icon name="plus" size={13} /> 新建因子 <Icon name="chevronDown" size={12} className="opacity-80" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onSelect={() => setCreateMarket('stock')}>
                <Icon name="barChart" size={14} className="text-primary" />
                <div>
                  <div className="font-medium">新建股票因子</div>
                  <div className="text-[0.6875rem] text-muted-foreground">A 股截面选股公式或 Python 类</div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCreateMarket('futures')}>
                <Icon name="database" size={14} className="text-brass" />
                <div>
                  <div className="font-medium">新建期货因子</div>
                  <div className="text-[0.6875rem] text-muted-foreground">主力连续合约时序与截面信号</div>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3.5 py-3.5 sm:px-7 sm:py-5">
        <div className="mx-auto max-w-[1440px] flex flex-col gap-4">
          <KpiStrip
            cols={5}
            items={[
              { label: '因子总数', value: String(total), sub: '研究资产' },
              { label: '股票因子', value: String(stockCnt), valueClass: 'text-primary', sub: '截面选股' },
              { label: '期货因子', value: String(futCnt), valueClass: 'text-brass', sub: '主力连续' },
              { label: '平均 IC', value: avgIc !== null ? `${avgIc >= 0 ? '+' : ''}${avgIc.toFixed(3)}` : '—', valueClass: signColor(avgIc), sub: '预测力' },
              { label: '平均 ICIR', value: avgIr !== null ? avgIr.toFixed(2) : '—', valueClass: signColor(avgIr), sub: '信号稳定性' },
            ]}
          />

          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 w-full sm:w-auto">
              <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border">
                {(['all', 'stock', 'futures'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMarket(m)}
                    className={cn(
                      'h-7 px-3 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap',
                      market === m ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground'
                    )}
                  >
                    {m === 'all' ? '全部' : m === 'stock' ? '股票' : '期货'}
                  </button>
                ))}
              </div>
              <div className="relative w-full sm:w-64">
                <Icon name="search" size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索因子名称或公式..." className="pl-8" />
              </div>
            </div>
            <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border">
              <button type="button" onClick={() => setViewMode('table')} className={cn('h-7 w-7 rounded-md inline-flex items-center justify-center cursor-pointer', viewMode === 'table' ? 'bg-card shadow-2xs' : 'text-muted-foreground')}>
                <Icon name="list" size={14} />
              </button>
              <button type="button" onClick={() => setViewMode('grid')} className={cn('h-7 w-7 rounded-md inline-flex items-center justify-center cursor-pointer', viewMode === 'grid' ? 'bg-card shadow-2xs' : 'text-muted-foreground')}>
                <Icon name="grid" size={14} />
              </button>
            </div>
          </div>

          {loading ? (
            <Card className="p-8 text-center text-xs text-muted-foreground">正在加载因子库...</Card>
          ) : items.length === 0 ? (
            <Card>
              <EmptyState
                icon={<Icon name="barChart" size={20} />}
                title="暂无因子资产"
                description="点击上方新建股票或期货因子开始检验。"
                action={<Button size="sm" onClick={() => setCreateMarket('stock')}><Icon name="plus" size={13} /> 新建股票因子</Button>}
              />
            </Card>
          ) : viewMode === 'table' ? (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                      <th className="text-left px-4 py-2.5 font-medium">因子名称</th>
                      <th className="text-left px-3 py-2.5 font-medium">市场 / 模式</th>
                      <th className="text-right px-3 py-2.5 font-medium">IC 均值</th>
                      <th className="text-right px-3 py-2.5 font-medium">ICIR</th>
                      <th className="text-right px-3 py-2.5 font-medium">多空年化</th>
                      <th className="text-left px-3 py-2.5 font-medium">标准化分布</th>
                      <th className="text-left px-3 py-2.5 font-medium">更新时间</th>
                      <th className="text-right px-4 py-2.5 font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {items.map((f, idx) => {
                      const s = f.last_run_summary
                      return (
                        <tr key={f.id} onClick={() => navigate(`/factors/${f.id}`)} className="hover:bg-card-subtle cursor-pointer">
                          <td className="px-4 py-3 min-w-[180px]">
                            <div className="font-semibold text-[0.8125rem]">{f.name}</div>
                            <div className="text-[0.6875rem] text-muted-foreground line-clamp-1">{f.description}</div>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <MarketBadge market={f.market} />
                              <Badge variant="neutral" className="font-mono">{f.code_type === 'python' ? 'Python' : '公式'}</Badge>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                            {s?.ic_mean != null ? `${s.ic_mean >= 0 ? '+' : ''}${s.ic_mean.toFixed(3)}` : '—'}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                            {s?.icir != null ? s.icir.toFixed(2) : '—'}
                          </td>
                          <td className={cn('px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap', signColor(s?.long_short_annual))}>
                            {fmtPct(s?.long_short_annual, 2, true)}
                          </td>
                          <td className="px-3 py-2"><DistributionSpark seed={idx + 1} /></td>
                          <td className="px-3 py-3 font-mono text-muted-foreground whitespace-nowrap">{fmtTime(f.updated_at)}</td>
                          <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" aria-label="因子操作">
                                  <Icon name="moreH" size={14} />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => navigate(`/factors/${f.id}`)}>
                                  <Icon name="barChart" size={13} /> 打开因子实验室
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => handleQuickOptimize(f)}>
                                  <Icon name="sparkles" size={13} /> AI 优化因子
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem danger onSelect={() => setDelTarget(f)}>
                                  <Icon name="trash" size={13} /> 删除因子
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {items.map((f) => (
                <Card key={f.id} onClick={() => navigate(`/factors/${f.id}`)} className="p-4 flex flex-col gap-3 cursor-pointer hover:border-primary/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm truncate">{f.name}</span>
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <MarketBadge market={f.market} />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label="因子操作">
                            <Icon name="moreH" size={14} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => navigate(`/factors/${f.id}`)}>
                            <Icon name="barChart" size={13} /> 打开因子实验室
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => handleQuickOptimize(f)}>
                            <Icon name="sparkles" size={13} /> AI 优化因子
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem danger onSelect={() => setDelTarget(f)}>
                            <Icon name="trash" size={13} /> 删除因子
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground line-clamp-2">{f.description}</p>
                  <Sparkline points={f.return_thumbnail} height={44} />
                  <div className="flex justify-between text-xs font-mono text-muted-foreground pt-2 border-t border-border">
                    <span>IC {f.last_run_summary?.ic_mean?.toFixed(3) ?? '—'}</span>
                    <span>ICIR {f.last_run_summary?.icir?.toFixed(2) ?? '—'}</span>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      </div>

      <Dialog open={!!createMarket} onOpenChange={(v) => !v && setCreateMarket(null)}>
        <DialogContent title={`新建${createMarket === 'futures' ? '期货' : '股票'}因子`} size="sm">
          <div className="flex flex-col gap-3">
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="因子名称（如：20日动量反转因子）" autoFocus />
            <Textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} rows={3} placeholder="简述因子构造逻辑..." />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setCreateMarket(null)}>取消</Button>
              <Button size="sm" onClick={handleCreate}>创建并进入详情</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!delTarget} onOpenChange={(v) => { if (!v) { setDelTarget(null); setDelConfirmName('') } }}>
        <DialogContent title="确认删除因子资产" size="sm">
          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              确定永久删除因子 <strong className="text-foreground">{delTarget?.name}</strong>？此操作不可恢复。
            </p>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">
                请输入 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">{delTarget?.name}</code> 确认
              </label>
              <Input value={delConfirmName} onChange={(e) => setDelConfirmName(e.target.value)} placeholder={delTarget?.name} />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={() => setDelTarget(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={delConfirmName.trim() !== delTarget?.name}
                onClick={handleDelete}
              >
                永久删除
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
