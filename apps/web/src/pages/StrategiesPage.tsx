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
  SelectBox,
} from '@/components/ui/overlays'
import { Sparkline } from '@/components/charts/Charts'
import type { PageResult, StrategyCard } from '@/types/api'

export function StrategiesPage() {
  const navigate = useNavigate()
  const { pushToast, setActiveConvId, fetchConversations } = useAppStore()
  const [items, setItems] = useState<StrategyCard[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [marketFilter, setMarketFilter] = useState<'all' | 'stock' | 'futures' | 'etf'>('all')
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState('updated_at')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')

  // Create Dialog
  const [createMarket, setCreateMarket] = useState<'stock' | 'futures' | 'etf' | null>(null)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [creating, setCreating] = useState(false)

  // Delete Confirm Dialog
  const [delTarget, setDelTarget] = useState<StrategyCard | null>(null)
  const [delConfirmName, setDelConfirmName] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ limit: '60', sort_by: sortBy, sort_order: 'desc' })
      if (marketFilter === 'stock') {
        params.set('market', 'stock')
        params.set('reference_market', 'stock')
      } else if (marketFilter === 'etf') {
        params.set('reference_market', 'etf')
      } else if (marketFilter === 'futures') {
        params.set('market', 'futures')
      }
      if (search.trim()) params.set('q', search.trim())
      const res = await apiRequest<PageResult<StrategyCard>>(`/strategy/page?${params}`)
      setItems(res.items || [])
      setTotal(res.total || 0)
    } catch (err: any) {
      pushToast({ title: '加载策略库失败', description: err.message, variant: 'error' })
    } finally {
      setLoading(false)
    }
  }, [marketFilter, search, sortBy, pushToast])

  useEffect(() => {
    load()
  }, [load])

  const handleCreate = async () => {
    if (!createMarket || !newName.trim()) {
      pushToast({ title: '请填写策略名称', variant: 'warning' })
      return
    }
    setCreating(true)
    try {
      const market = createMarket === 'futures' ? 'futures' : 'stock'
      const res = await apiRequest<{ id: string }>('/strategy', {
        method: 'POST',
        body: {
          name: newName.trim(),
          description: newDesc.trim() || `新建${createMarket === 'futures' ? '期货' : createMarket === 'etf' ? 'ETF' : '股票'}策略草稿`,
          market,
          reference_market: createMarket,
        },
      })
      setCreateMarket(null)
      setNewName('')
      setNewDesc('')
      pushToast({ title: '策略已创建', description: '进入策略详情可编写代码并运行回测', variant: 'success' })
      navigate(`/strategies/${res.id}`)
    } catch (err: any) {
      pushToast({ title: '创建失败', description: err.message, variant: 'error' })
    } finally {
      setCreating(false)
    }
  }

  const handleQuickAi = async (s: StrategyCard, kind: 'ai-repair' | 'ai-optimize') => {
    try {
      const res = await apiRequest<{ conversation_id: string }>(`/strategy/${s.id}/${kind}`, { method: 'POST' })
      await fetchConversations()
      setActiveConvId(res.conversation_id)
      pushToast({
        title: kind === 'ai-repair' ? `已启动 AI 修复 · ${s.name}` : `已启动 AI 优化 · ${s.name}`,
        description: '已在工作台开启专属会话',
        variant: 'success',
      })
      navigate('/')
    } catch (err: any) {
      pushToast({ title: '启动 AI 辅助失败', description: err.message, variant: 'error' })
    }
  }

  const handleDelete = async () => {
    if (!delTarget || delConfirmName.trim() !== delTarget.name) return
    try {
      await apiRequest(`/strategy/${delTarget.id}?confirm_name=${encodeURIComponent(delTarget.name)}`, { method: 'DELETE' })
      setDelTarget(null)
      setDelConfirmName('')
      pushToast({ title: '策略已删除' })
      load()
    } catch (err: any) {
      pushToast({ title: '删除失败', description: err.message, variant: 'error' })
    }
  }

  const withRuns = items.filter((s) => s.last_run_summary?.total_return !== undefined && s.last_run_summary?.total_return !== null)
  const avgAnnual =
    withRuns.length > 0
      ? withRuns.reduce((a, s) => a + (s.last_run_summary?.annual_return ?? 0), 0) / withRuns.length
      : null
  const avgDd =
    withRuns.length > 0
      ? withRuns.reduce((a, s) => a + (s.last_run_summary?.max_drawdown ?? 0), 0) / withRuns.length
      : null
  const avgSharpe =
    withRuns.length > 0
      ? withRuns.reduce((a, s) => a + (s.last_run_summary?.sharpe ?? 0), 0) / withRuns.length
      : null

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-3 sm:gap-4 border-b border-border px-4 py-3 sm:px-7 sm:py-4 shrink-0">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold tracking-[0.12em] uppercase text-muted-foreground">Strategy Library</div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">策略库</h1>
          <p className="text-xs text-muted-foreground mt-0.5">统一管理股票、期货与 ETF 量化策略资产、历史回测快照与可绑定仿真版本。</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm">
                <Icon name="plus" size={13} /> 新建策略 <Icon name="chevronDown" size={12} className="opacity-80" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onSelect={() => setCreateMarket('stock')}>
                <Icon name="candlestick" size={14} className="text-primary" />
                <div>
                  <div className="font-medium">新建股票策略</div>
                  <div className="text-[0.6875rem] text-muted-foreground">A 股选股、轮动、指数增强</div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCreateMarket('futures')}>
                <Icon name="database" size={14} className="text-brass" />
                <div>
                  <div className="font-medium">新建期货策略</div>
                  <div className="text-[0.6875rem] text-muted-foreground">商品/股指主连 CTA 趋势套利</div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCreateMarket('etf')}>
                <Icon name="layers" size={14} className="text-ok" />
                <div>
                  <div className="font-medium">新建 ETF 策略</div>
                  <div className="text-[0.6875rem] text-muted-foreground">宽基与行业 ETF 配置轮动</div>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3.5 py-3.5 sm:px-7 sm:py-5">
        <div className="mx-auto max-w-[1440px] flex flex-col gap-4">
          {/* KPI Strip */}
          <KpiStrip
            cols={5}
            items={[
              { label: '策略资产总数', value: String(total), sub: `已回测 ${withRuns.length}` },
              { label: '待回测草稿', value: String(Math.max(0, items.length - withRuns.length)), sub: '未运行或草稿' },
              { label: '平均年化收益', value: fmtPct(avgAnnual, 2, true), valueClass: signColor(avgAnnual), sub: '已回测策略均值' },
              { label: '平均最大回撤', value: fmtPct(avgDd, 2, true, false), valueClass: 'text-neg', sub: '区间风控水平' },
              { label: '平均夏普比率', value: avgSharpe !== null ? avgSharpe.toFixed(2) : '—', sub: '风险调整收益' },
            ]}
          />

          {/* Filter & Search Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 w-full sm:w-auto">
              <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border">
                {(
                  [
                    { id: 'all', l: '全部' },
                    { id: 'stock', l: '股票' },
                    { id: 'futures', l: '期货' },
                    { id: 'etf', l: 'ETF' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMarketFilter(m.id)}
                    className={cn(
                      'h-7 px-3 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap',
                      marketFilter === m.id ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {m.l}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-68">
                <Icon name="search" size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索策略名称或说明..." className="pl-8" />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <SelectBox
                value={sortBy}
                onValueChange={setSortBy}
                options={[
                  { value: 'updated_at', label: '排序：更新时间' },
                  { value: 'total_return', label: '排序：累计收益' },
                  { value: 'sharpe', label: '排序：夏普比率' },
                ]}
                className="w-36"
              />
              <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border">
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  className={cn('h-7 w-7 rounded-md inline-flex items-center justify-center cursor-pointer', viewMode === 'grid' ? 'bg-card shadow-2xs' : 'text-muted-foreground')}
                >
                  <Icon name="grid" size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  className={cn('h-7 w-7 rounded-md inline-flex items-center justify-center cursor-pointer', viewMode === 'list' ? 'bg-card shadow-2xs' : 'text-muted-foreground')}
                >
                  <Icon name="list" size={14} />
                </button>
              </div>
            </div>
          </div>

          {/* Content */}
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {[1, 2, 3].map((n) => (
                <Card key={n} className="p-4 h-52 animate-pulse bg-card-subtle" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <Card>
              <EmptyState
                icon={<Icon name="layers" size={20} />}
                title="暂无策略资产"
                description="点击上方新建按钮创建股票、期货或 ETF 策略，或在对话工作台用自然语言生成。"
                action={
                  <Button size="sm" onClick={() => setCreateMarket('stock')}>
                    <Icon name="plus" size={13} /> 新建股票策略
                  </Button>
                }
              />
            </Card>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {items.map((s) => {
                const run = s.last_run_summary
                return (
                  <Card
                    key={s.id}
                    className="p-4 flex flex-col gap-3 transition-all hover:border-primary/40 hover:shadow-sm hover:-translate-y-0.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => navigate(`/strategies/${s.id}`)}
                          className="text-[14.5px] font-semibold tracking-tight text-left hover:text-primary truncate block w-full cursor-pointer"
                        >
                          {s.name}
                        </button>
                        <div className="flex items-center gap-1.5 mt-1.5">
                          <MarketBadge market={s.market} refMarket={s.reference_market} />
                          {run?.data_version && <Badge variant="neutral">{run.data_version}</Badge>}
                        </div>
                      </div>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label="策略操作">
                            <Icon name="moreH" size={15} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => navigate(`/strategies/${s.id}`)}>
                            <Icon name="code" size={13} /> 打开详情与编辑器
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => handleQuickAi(s, 'ai-optimize')}>
                            <Icon name="sparkles" size={13} /> AI 优化策略
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => handleQuickAi(s, 'ai-repair')}>
                            <Icon name="sparkles" size={13} /> AI 修复代码
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem danger onSelect={() => setDelTarget(s)}>
                            <Icon name="trash" size={13} /> 删除策略
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>

                    <p className="text-xs text-muted-foreground line-clamp-2 min-h-[32px] leading-relaxed">
                      {s.description || '暂无策略说明'}
                    </p>

                    <div
                      onClick={() => navigate(`/strategies/${s.id}`)}
                      className="rounded-lg border border-border bg-card-subtle p-3 cursor-pointer"
                    >
                      {run && run.total_return !== undefined && run.total_return !== null ? (
                        <div className="grid grid-cols-[1fr_104px] gap-3 items-center">
                          <div>
                            <div className="flex items-baseline justify-between mb-1">
                              <span className="text-[10.5px] text-muted-foreground">累计收益</span>
                              <span className={cn('font-mono tabular-nums text-sm font-semibold', signColor(run.total_return))}>
                                {fmtPct(run.total_return, 2, true)}
                              </span>
                            </div>
                            <Sparkline points={s.equity_thumbnail} height={46} />
                          </div>
                          <div className="border-l border-border pl-3 flex flex-col gap-1.5 font-mono tabular-nums">
                            <div>
                              <div className="text-[10px] text-muted-foreground font-sans">年化</div>
                              <div className={cn('text-xs font-semibold', signColor(run.annual_return))}>
                                {fmtPct(run.annual_return, 2, true)}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] text-muted-foreground font-sans">回撤</div>
                              <div className="text-xs font-semibold text-neg">{fmtPct(run.max_drawdown, 2, true, false)}</div>
                            </div>
                            <div>
                              <div className="text-[10px] text-muted-foreground font-sans">夏普</div>
                              <div className="text-xs font-semibold">{run.sharpe?.toFixed(2) ?? '—'}</div>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="py-4 text-center">
                          <div className="text-xs font-medium text-muted-foreground">暂无回测结果</div>
                          <div className="text-[11px] text-muted-foreground/70 mt-0.5">进入详情页编辑代码并发起首次回测</div>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-border text-[11px] text-muted-foreground">
                      <span className="font-mono">{fmtTime(s.updated_at)}</span>
                      <button
                        type="button"
                        onClick={() => navigate(`/strategies/${s.id}`)}
                        className="text-xs text-primary hover:underline cursor-pointer"
                      >
                        详情 →
                      </button>
                    </div>
                  </Card>
                )
              })}
            </div>
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                      <th className="text-left px-4 py-2.5 font-medium">策略名称</th>
                      <th className="text-left px-3 py-2.5 font-medium">市场</th>
                      <th className="text-right px-3 py-2.5 font-medium">累计收益</th>
                      <th className="text-right px-3 py-2.5 font-medium">年化收益</th>
                      <th className="text-right px-3 py-2.5 font-medium">最大回撤</th>
                      <th className="text-right px-3 py-2.5 font-medium">夏普</th>
                      <th className="text-left px-3 py-2.5 font-medium">更新时间</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border whitespace-nowrap">
                    {items.map((s) => {
                      const run = s.last_run_summary
                      return (
                        <tr
                          key={s.id}
                          onClick={() => navigate(`/strategies/${s.id}`)}
                          className="hover:bg-card-subtle cursor-pointer"
                        >
                          <td className="px-4 py-3 font-medium">{s.name}</td>
                          <td className="px-3 py-3"><MarketBadge market={s.market} refMarket={s.reference_market} /></td>
                          <td className={cn('px-3 py-3 text-right font-mono tabular-nums', signColor(run?.total_return))}>
                            {run ? fmtPct(run.total_return, 2, true) : '暂无回测'}
                          </td>
                          <td className={cn('px-3 py-3 text-right font-mono tabular-nums', signColor(run?.annual_return))}>
                            {fmtPct(run?.annual_return, 2, true)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-neg">
                            {fmtPct(run?.max_drawdown, 2, true, false)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums">{run?.sharpe?.toFixed(2) ?? '—'}</td>
                          <td className="px-3 py-3 font-mono text-muted-foreground">{fmtTime(s.updated_at)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      </div>

      {/* Create Strategy Dialog */}
      <Dialog open={!!createMarket} onOpenChange={(v) => !v && setCreateMarket(null)}>
        <DialogContent title={`新建${createMarket === 'futures' ? '期货' : createMarket === 'etf' ? 'ETF' : '股票'}策略`} size="sm">
          <div className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">策略名称 *</label>
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例如：沪深300动量轮动策略" autoFocus />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">策略说明</label>
              <Textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} rows={3} placeholder="简述标的池、信号逻辑、调仓与风控规则..." />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={() => setCreateMarket(null)}>
                取消
              </Button>
              <Button size="sm" disabled={creating} onClick={handleCreate}>
                {creating ? '创建中...' : '保存并进入详情'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <Dialog open={!!delTarget} onOpenChange={(v) => { if (!v) { setDelTarget(null); setDelConfirmName('') } }}>
        <DialogContent title="确认删除策略资产" size="sm">
          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              确定永久删除策略 <strong className="text-foreground">{delTarget?.name}</strong>？此操作不可恢复。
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
