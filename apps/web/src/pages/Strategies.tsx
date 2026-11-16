import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Loader2, Plus, Search, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import type { Market, Page, ReferenceMarket, StrategyCard } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { MarketBadge } from '@/components/MarketBadge'
import { StatusBadge } from '@/components/StatusBadge'
import { Sparkline } from '@/components/Sparkline'
import { Button } from '@/components/ui/button'
import { Input, Select, Field } from '@/components/ui/input'
import { Textarea } from '@/components/ui/input'
import { ConfirmDialog, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyPane, ErrorPane, SkeletonCards } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { fmtPct, fmtDateTime } from '@/lib/format'

type Filter = 'all' | Market
type RefFilter = 'all' | 'stock' | 'futures' | 'etf'

const SORT_METRICS = [
  { value: 'updated_at', label: '更新时间' },
  { value: 'total_return', label: '总收益' },
  { value: 'annual_return', label: '年化收益' },
  { value: 'sharpe', label: '夏普比率' },
  { value: 'max_drawdown', label: '最大回撤' },
] as const

const CREATE_OPTIONS: { market: Market; referenceMarket: ReferenceMarket; label: string; desc: string }[] = [
  { market: 'stock', referenceMarket: 'stock', label: '股票策略', desc: 'A 股个股研究' },
  { market: 'futures', referenceMarket: 'futures', label: '期货策略', desc: '国内期货合约' },
  { market: 'stock', referenceMarket: 'etf', label: 'ETF 策略', desc: '场内基金轮动' },
]

export default function StrategiesPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState<StrategyCard[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [refFilter, setRefFilter] = useState<RefFilter>('all')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState<string>('updated_at')
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc')
  const [createFor, setCreateFor] = useState<(typeof CREATE_OPTIONS)[number] | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<StrategyCard | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      const page = await api.get<Page<StrategyCard>>('/strategy/page', {
        market: filter === 'all' ? undefined : filter,
        reference_market: refFilter === 'all' ? undefined : refFilter,
        offset: 0,
        limit: 60,
        q: search || undefined,
        sort_by: sortBy,
        sort_order: sortOrder,
      })
      setItems(page.items)
    } catch (e) {
      setError(e)
    }
  }, [filter, refFilter, search, sortBy, sortOrder])

  useEffect(() => {
    const t = setTimeout(() => void load(), 250)
    return () => clearTimeout(t)
  }, [load])

  const create = async (name: string, description: string) => {
    if (!createFor) return
    setCreating(true)
    try {
      const res = await api.post<{ id: string }>('/strategy', {
        name,
        description,
        market: createFor.market,
        reference_market: createFor.referenceMarket,
      })
      toast.success('策略已创建，接下来编写代码并配置回测')
      navigate(`/strategies/${res.id}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setCreating(false)
    }
  }

  const remove = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await api.del(`/strategy/${deleteTarget.id}`, { confirm_name: deleteTarget.name })
      toast.success(`已删除策略「${deleteTarget.name}」`)
      setDeleteTarget(null)
      void load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setDeleting(false)
    }
  }

  const filters: { key: Filter | RefFilter; label: string }[] = [
    { key: 'all', label: '全部' },
    { key: 'stock', label: '股票' },
    { key: 'futures', label: '期货' },
    { key: 'etf', label: 'ETF' },
  ]

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader
        title="策略库"
        description="管理股票、期货与 ETF 策略：查看最近回测摘要，进入详情编辑代码、运行回测与保存版本。"
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="default">
                <Plus /> 新建策略
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {CREATE_OPTIONS.map((o) => (
                <DropdownMenuItem key={o.label} onSelect={() => setCreateFor(o)}>
                  <div>
                    <p className="text-[13px] font-medium">{o.label}</p>
                    <p className="text-xs text-muted">{o.desc}</p>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      {/* 工具栏 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl bg-surface-3/60 p-1">
          {filters.map((f) => (
            <button
              key={f.key}
              onClick={() => {
                setFilter(f.key === 'etf' ? 'stock' : (f.key as Filter))
                setRefFilter(f.key === 'stock' || f.key === 'futures' || f.key === 'etf' ? (f.key as RefFilter) : 'all')
                if (f.key === 'all') setRefFilter('all')
              }}
              className={cn(
                'rounded-lg px-3 py-1.5 text-[13px] font-medium text-muted transition-colors hover:text-ink',
                (f.key === 'all' && filter === 'all' && refFilter === 'all') ||
                  (f.key !== 'all' && (f.key === 'etf' ? filter === 'stock' && refFilter === 'etf' : filter === f.key && refFilter !== 'etf'))
                  ? 'bg-surface text-accent-strong shadow-sm'
                  : '',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative min-w-52 flex-1 sm:max-w-72">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted/60" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索名称、代码或备注" className="pl-8" />
        </div>
        <Select value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="排序指标" className="w-32">
          {SORT_METRICS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
        <Button
          variant="outline"
          size="icon"
          aria-label={sortOrder === 'desc' ? '降序' : '升序'}
          title={sortOrder === 'desc' ? '降序' : '升序'}
          onClick={() => setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
        >
          {sortOrder === 'desc' ? <ArrowDownWideNarrow /> : <ArrowUpNarrowWide />}
        </Button>
      </div>

      {items != null && items.length > 0 && (
        <p className="pb-2 text-[13px] text-muted tnum">共 {items.length} 个策略</p>
      )}

      {error ? (
        <ErrorPane error={error} onRetry={load} />
      ) : items == null ? (
        <SkeletonCards />
      ) : items.length === 0 ? (
        <EmptyPane
          title={search || filter !== 'all' ? '没有匹配的策略' : '还没有策略'}
          hint={search || filter !== 'all' ? '试试清除搜索条件或切换市场筛选' : '从模板或对话工作台生成，也可以直接新建空白策略'}
          action={
            (search || filter !== 'all') && (
              <Button variant="outline" size="sm" onClick={() => { setQ(''); setSearch(''); setFilter('all'); setRefFilter('all') }}>
                清除筛选
              </Button>
            )
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {items.map((s) => (
            <div
              key={s.id}
              className="group flex cursor-pointer flex-col rounded-2xl border border-line bg-surface p-4 transition-all hover:-translate-y-px hover:border-accent/35 hover:shadow-panel"
              onClick={() => navigate(`/strategies/${s.id}`)}
              role="link"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && navigate(`/strategies/${s.id}`)}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <h3 className="truncate text-[14px] font-semibold text-ink">{s.name}</h3>
                  <MarketBadge market={s.market} referenceMarket={s.reference_market} />
                </div>
                <Button
                  variant="ghost"
                  size="iconSm"
                  aria-label={`删除策略 ${s.name}`}
                  className="opacity-0 transition-opacity group-hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation()
                    setDeleteTarget(s)
                  }}
                >
                  <Trash2 className="text-down" />
                </Button>
              </div>
              <p className="mt-1 line-clamp-2 min-h-8 text-xs leading-relaxed text-muted">{s.description || '暂无描述'}</p>
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  {s.last_run_summary ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={s.last_run_summary.status} />
                      {s.last_run_summary.metrics?.total_return != null && (
                        <span
                          className={cn(
                            'tnum text-xs font-semibold',
                            s.last_run_summary.metrics.total_return >= 0 ? 'text-up' : 'text-down',
                          )}
                        >
                          {fmtPct(s.last_run_summary.metrics.total_return)}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-xs text-muted/70">暂无回测</span>
                  )}
                </div>
                <Sparkline data={s.equity_thumbnail} width={120} height={32} />
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-2">
                <p className="text-[11px] text-muted/70">更新于 {fmtDateTime(s.updated_at)}</p>
                <Button
                  variant="link"
                  size="xs"
                  onClick={(e) => {
                    e.stopPropagation()
                    navigate(`/strategies/${s.id}`)
                  }}
                >
                  查看详情 →
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 新建 */}
      <CreateDialog
        target={createFor}
        onClose={() => setCreateFor(null)}
        onSubmit={create}
        loading={creating}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(v) => !v && setDeleteTarget(null)}
        title="删除策略"
        description={
          <>
            将删除策略「{deleteTarget?.name}」及其代码与参数配置；已产生的运行记录与保存版本将一并移除，此操作不可撤销。
          </>
        }
        requireText={deleteTarget?.name}
        confirmText="删除策略"
        danger
        loading={deleting}
        onConfirm={() => void remove()}
      />
    </div>
  )
}

function CreateDialog({
  target,
  onClose,
  onSubmit,
  loading,
}: {
  target: (typeof CREATE_OPTIONS)[number] | null
  onClose: () => void
  onSubmit: (name: string, description: string) => void
  loading: boolean
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  useEffect(() => {
    if (target) {
      setName('')
      setDescription('')
    }
  }, [target])
  return (
    <Dialog open={!!target} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[min(26rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>新建{target?.label ?? '策略'}</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          <Field label="策略名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：沪深300双均线轮动" autoFocus />
          </Field>
          <Field label="描述" hint="记录研究动机与适用市场，方便日后回顾">
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="策略思路…" />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button variant="default" disabled={!name.trim() || loading} onClick={() => onSubmit(name.trim(), description.trim())}>
            {loading && <Loader2 className="animate-spin" />}
            创建并编辑
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
