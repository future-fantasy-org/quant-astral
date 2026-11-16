import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2, Plus, Search, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import type { FactorCard, Market, Page } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { MarketBadge } from '@/components/MarketBadge'
import { Sparkline } from '@/components/Sparkline'
import { StatusBadge } from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { ConfirmDialog, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyPane, ErrorPane, SkeletonCards } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { fmtDateTime, fmtNum } from '@/lib/format'

export default function FactorsPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState<FactorCard[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [filter, setFilter] = useState<'all' | Market>('all')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [createFor, setCreateFor] = useState<Market | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<FactorCard | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      const page = await api.get<Page<FactorCard>>('/factor/page', {
        market: filter === 'all' ? undefined : filter,
        offset: 0,
        limit: 60,
        q: search || undefined,
      })
      setItems(page.items)
    } catch (e) {
      setError(e)
    }
  }, [filter, search])

  useEffect(() => {
    const t = setTimeout(() => void load(), 250)
    return () => clearTimeout(t)
  }, [load])

  const create = async (name: string, description: string) => {
    if (!createFor) return
    setCreating(true)
    try {
      const res = await api.post<{ id: string }>('/factor', { name, description, market: createFor })
      toast.success('因子已创建，接下来编辑公式或代码')
      navigate(`/factors/${res.id}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader
        title="因子库"
        description="管理选股与期货因子：编辑公式或 Python 实现，运行 IC 分析并转为选股策略。"
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="default">
                <Plus /> 新建因子
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setCreateFor('stock')}>
                <div>
                  <p className="text-[13px] font-medium">股票因子</p>
                  <p className="text-xs text-muted">A 股截面因子</p>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCreateFor('futures')}>
                <div>
                  <p className="text-[13px] font-medium">期货因子</p>
                  <p className="text-xs text-muted">主力连续合约</p>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl bg-surface-3/60 p-1">
          {(['all', 'stock', 'futures'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                'rounded-lg px-3 py-1.5 text-[13px] font-medium text-muted transition-colors hover:text-ink',
                filter === f && 'bg-surface text-accent-strong shadow-sm',
              )}
            >
              {f === 'all' ? '全部' : f === 'stock' ? '股票' : '期货'}
            </button>
          ))}
        </div>
        <div className="relative min-w-52 flex-1 sm:max-w-72">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted/60" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索名称、公式或备注" className="pl-8" />
        </div>
      </div>

      {items != null && items.length > 0 && (
        <p className="pb-2 text-[13px] text-muted tnum">共 {items.length} 个因子</p>
      )}

      {error ? (
        <ErrorPane error={error} onRetry={load} />
      ) : items == null ? (
        <SkeletonCards />
      ) : items.length === 0 ? (
        <EmptyPane
          title={search || filter !== 'all' ? '没有匹配的因子' : '还没有因子'}
          hint={search || filter !== 'all' ? '试试清除搜索条件或切换市场' : '在对话工作台生成，或直接新建因子编写公式'}
          action={
            (search || filter !== 'all') && (
              <Button variant="outline" size="sm" onClick={() => { setQ(''); setSearch(''); setFilter('all') }}>
                清除筛选
              </Button>
            )
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {items.map((f) => (
            <div
              key={f.id}
              role="link"
              tabIndex={0}
              onClick={() => navigate(`/factors/${f.id}`)}
              onKeyDown={(e) => e.key === 'Enter' && navigate(`/factors/${f.id}`)}
              className="group flex cursor-pointer flex-col rounded-2xl border border-line bg-surface p-4 transition-all hover:-translate-y-px hover:border-accent/35 hover:shadow-panel"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <h3 className="truncate text-[14px] font-semibold text-ink">{f.name}</h3>
                  <MarketBadge market={f.market} />
                  <Badge variant="outline">{f.code_type === 'formula' ? '公式' : 'Python'}</Badge>
                </div>
                <Button
                  variant="ghost"
                  size="iconSm"
                  aria-label={`删除因子 ${f.name}`}
                  className="opacity-0 transition-opacity group-hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation()
                    setDeleteTarget(f)
                  }}
                >
                  <Trash2 className="text-down" />
                </Button>
              </div>
              <p className="mt-1 line-clamp-2 min-h-8 text-xs leading-relaxed text-muted">{f.description || '暂无描述'}</p>
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  {f.last_run_summary ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={f.last_run_summary.status} />
                      {f.last_run_summary.metrics?.ic_mean != null && (
                        <span className="tnum text-xs font-semibold text-ink">IC {fmtNum(f.last_run_summary.metrics.ic_mean)}</span>
                      )}
                    </div>
                  ) : (
                    <span className="text-xs text-muted/70">暂无分析</span>
                  )}
                </div>
                <Sparkline data={f.equity_thumbnail} width={120} height={32} />
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-2">
                <p className="text-[11px] text-muted/70">更新于 {fmtDateTime(f.updated_at)}</p>
                <Button
                  variant="link"
                  size="xs"
                  onClick={(e) => {
                    e.stopPropagation()
                    navigate(`/factors/${f.id}`)
                  }}
                >
                  查看详情 →
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <CreateFactorDialog target={createFor} onClose={() => setCreateFor(null)} onSubmit={create} loading={creating} />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(v) => !v && setDeleteTarget(null)}
        title="删除因子"
        description={<>将删除因子「{deleteTarget?.name}」及其代码与分析参数；历史分析记录将一并移除，此操作不可撤销。</>}
        requireText={deleteTarget?.name}
        confirmText="删除因子"
        danger
        loading={deleting}
        onConfirm={async () => {
          if (!deleteTarget) return
          setDeleting(true)
          try {
            await api.del(`/factor/${deleteTarget.id}`, { confirm_name: deleteTarget.name })
            toast.success(`已删除因子「${deleteTarget.name}」`)
            setDeleteTarget(null)
            void load()
          } catch (e) {
            toast.error((e as Error).message)
          } finally {
            setDeleting(false)
          }
        }}
      />
    </div>
  )
}

function CreateFactorDialog({
  target,
  onClose,
  onSubmit,
  loading,
}: {
  target: Market | null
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
          <DialogTitle>新建{target === 'futures' ? '期货' : '股票'}因子</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          <Field label="因子名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：20 日反转因子" autoFocus />
          </Field>
          <Field label="描述" hint="记录因子逻辑与预期方向">
            <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="因子思路…" />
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
