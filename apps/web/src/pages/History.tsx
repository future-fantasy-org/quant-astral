import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import type { Market, Page, StrategyRunDetail, StrategyRunSummary } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { StatusBadge } from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Table, Td, Th, Tr } from '@/components/ui/table'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { Pagination } from '@/components/ui/pagination'
import { fmtDateTime, fmtNum, fmtPctPlain } from '@/lib/format'

interface HistoryAsset { id: string; name: string; market: Market; run_count?: number; last_run_at?: string }

export default function HistoryPage() {
  const navigate = useNavigate()
  const [kind, setKind] = useState<'strategy' | 'factor'>('strategy')
  const [market, setMarket] = useState<'all' | Market>('all')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [assets, setAssets] = useState<HistoryAsset[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [runs, setRuns] = useState<StrategyRunSummary[] | null>(null)
  const [runsError, setRunsError] = useState<unknown>(null)
  const [sortBy, setSortBy] = useState('created_at')
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc')
  const [offset, setOffset] = useState(0)
  const [total, setTotal] = useState(0)
  const limit = 20
  const [snapshotRun, setSnapshotRun] = useState<StrategyRunSummary | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setSearch(q), 250)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    setAssets(null)
    setSelected(null)
    setRuns(null)
    const path = kind === 'strategy' ? '/run-history/strategies/page' : '/run-history/factors/page'
    api
      .get<Page<HistoryAsset>>(path, { offset: 0, limit: 60, market: market === 'all' ? undefined : market, q: search || undefined })
      .then((p) => {
        setAssets(p.items)
        setSelected(p.items[0]?.id ?? null)
      })
      .catch((e) => setError(e))
  }, [kind, market, search])

  const loadRuns = useCallback(async () => {
    if (!selected) {
      setRuns([])
      return
    }
    setRuns(null)
    setRunsError(null)
    const path = kind === 'strategy' ? '/run-history/strategy-runs/page' : '/run-history/factor-runs/page'
    try {
      const p = await api.get<Page<StrategyRunSummary>>(path, {
        [kind === 'strategy' ? 'strategy_id' : 'factor_id']: selected,
        offset,
        limit,
        sort_by: sortBy,
        sort_order: sortOrder,
      })
      setRuns(p.items)
      setTotal(p.total)
    } catch (e) {
      setRunsError(e)
    }
  }, [kind, selected, offset, sortBy, sortOrder])

  useEffect(() => {
    void loadRuns()
  }, [loadRuns])
  useEffect(() => setOffset(0), [selected, sortBy, sortOrder])

  const SORTS = [
    { value: 'created_at', label: '运行时间' },
    { value: 'total_return', label: '总收益' },
    { value: 'sharpe', label: '夏普' },
    { value: 'max_drawdown', label: '最大回撤' },
    { value: 'trade_count', label: '交易数' },
  ]

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader
        title="运行历史"
        description="按策略或因子检索全部回测与分析记录，比较不同版本、参数与区间的结果。"
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
        {/* 左：对象列表 */}
        <div className="rounded-2xl border border-line bg-surface">
          <div className="border-b border-line p-2.5">
            <div className="flex rounded-lg bg-surface-3/60 p-0.5">
              {(['strategy', 'factor'] as const).map((k) => (
                <button
                  key={k}
                  onClick={() => setKind(k)}
                  className={cn('flex-1 rounded-md px-2 py-1.5 text-xs font-medium', kind === k ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink')}
                >
                  {k === 'strategy' ? '策略' : '因子'}
                </button>
              ))}
            </div>
            <div className="mt-2 grid gap-2">
              <Select value={market} onChange={(e) => setMarket(e.target.value as 'all' | Market)} aria-label="市场筛选">
                <option value="all">全部市场</option>
                <option value="stock">股票</option>
                <option value="futures">期货</option>
              </Select>
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted/60" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索名称" className="h-8 pl-7 text-xs" />
              </div>
            </div>
          </div>
          <div className="max-h-[60dvh] overflow-y-auto p-1.5">
            {error ? (
              <ErrorPane error={error} />
            ) : assets == null ? (
              <LoadingPane />
            ) : assets.length === 0 ? (
              <EmptyPane title="没有匹配对象" hint="调整搜索或市场筛选" />
            ) : (
              <ul className="grid gap-0.5">
                {assets.map((a) => (
                  <li key={a.id}>
                    <button
                      onClick={() => setSelected(a.id)}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors',
                        selected === a.id ? 'bg-accent-tint font-medium text-accent-strong' : 'text-muted hover:bg-surface-3 hover:text-ink',
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{a.name}</span>
                        <span className="block text-[11px] text-muted/80">
                          {a.market === 'stock' ? '股票' : '期货'}
                          {a.run_count != null ? ` · ${a.run_count} 次运行` : ''}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* 右：运行记录 */}
        <div className="min-w-0 rounded-2xl border border-line bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
            <h2 className="text-[14px] font-semibold text-ink">
              {assets?.find((a) => a.id === selected)?.name ?? '运行记录'}
            </h2>
            <div className="flex items-center gap-2">
              <Select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="h-8 w-28 text-xs" aria-label="排序指标">
                {SORTS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
              <Button variant="outline" size="sm" onClick={() => setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}>
                {sortOrder === 'desc' ? '降序' : '升序'}
              </Button>
            </div>
          </div>
          {runsError ? (
            <ErrorPane error={runsError} onRetry={loadRuns} />
          ) : runs == null ? (
            <LoadingPane />
          ) : runs.length === 0 ? (
            <EmptyPane
              title={selected ? '所选对象尚未运行' : '选择左侧对象查看运行'}
              hint={selected ? '进入详情页运行一次回测或分析' : undefined}
              action={
                selected && (
                  <Button size="sm" variant="outline" onClick={() => navigate(kind === 'strategy' ? `/strategies/${selected}` : `/factors/${selected}`)}>
                    打开详情页
                  </Button>
                )
              }
            />
          ) : (
            <div className="p-3">
              <Table>
                <thead>
                  <tr>
                    <Th>状态</Th>
                    <Th>时间</Th>
                    <Th>区间</Th>
                    <Th>总收益</Th>
                    <Th>夏普</Th>
                    <Th>最大回撤</Th>
                    <Th>交易数</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => {
                    const m = r.metrics
                    return (
                      <Tr key={r.id}>
                        <Td><StatusBadge status={r.status} /></Td>
                        <Td className="tnum whitespace-nowrap text-muted">{fmtDateTime(r.created_at)}</Td>
                        <Td className="tnum whitespace-nowrap text-xs text-muted">
                          {String(r.params?.period_start ?? '—').slice(0, 10)} ~ {String(r.params?.period_end ?? '—').slice(0, 10)}
                        </Td>
                        <Td className="tnum">{m?.total_return != null ? fmtPctPlain(m.total_return) : '—'}</Td>
                        <Td className="tnum">{fmtNum(m?.sharpe)}</Td>
                        <Td className="tnum">{m?.max_drawdown != null ? fmtPctPlain(m.max_drawdown) : '—'}</Td>
                        <Td className="tnum">{m?.trade_count ?? '—'}</Td>
                        <Td>
                          <div className="flex items-center gap-1.5">
                            <Link
                              to={kind === 'strategy' ? `/strategies/${r.strategy_id}` : '#'}
                            className="text-xs text-accent hover:underline"
                            onClick={(e) => {
                              if (kind === 'factor') {
                                e.preventDefault()
                                navigate(`/factors/${(r as unknown as { factor_id: string }).factor_id}`)
                              }
                            }}
                            >
                              查看结果 →
                            </Link>
                            <Button variant="ghost" size="xs" onClick={() => setSnapshotRun(r)}>
                              参数
                            </Button>
                          </div>
                        </Td>
                      </Tr>
                    )
                  })}
                </tbody>
              </Table>
              <Pagination offset={offset} limit={limit} total={total} onChange={setOffset} />
            </div>
          )}
        </div>
      </div>
      <RunSnapshotDialog run={snapshotRun} kind={kind} onClose={() => setSnapshotRun(null)} />
    </div>
  )
}


function RunSnapshotDialog({ run, kind, onClose }: { run: StrategyRunSummary | null; kind: 'strategy' | 'factor'; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null)
  useEffect(() => {
    setCode(null)
    if (run?.id && kind === 'strategy') {
      api.get<StrategyRunDetail>(`/strategy-runs/${run.id}`).then((d) => setCode(d.code)).catch(() => setCode(null))
    }
  }, [run, kind])
  if (!run) return null
  const p = run.params ?? ({} as Record<string, unknown>)
  const pairs: [string, string][] = [
    ['运行编号', run.id],
    ['状态', run.status],
    ['开始日期', String(p.period_start ?? '—').slice(0, 10)],
    ['结束日期', String(p.period_end ?? '—').slice(0, 10)],
    ['初始资金', p.init_cash != null ? `${Number(p.init_cash).toLocaleString('zh-CN')} 元` : '—'],
    ['基准', String(p.benchmark ?? '无') || '无'],
    ['频率', String(p.frequency ?? '1d')],
    ['滑点', p.slippage != null ? String(p.slippage) : '—'],
    ['手续费倍率', p.fee_rate_multiplier != null ? String(p.fee_rate_multiplier) : '—'],
  ]
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[min(32rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>运行参数快照</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid max-h-[70dvh] gap-3 overflow-y-auto">
          <Table>
            <thead>
              <tr>
                <Th>字段</Th>
                <Th>快照</Th>
              </tr>
            </thead>
            <tbody>
              {pairs.map(([k, v]) => (
                <Tr key={k}>
                  <Td className="text-muted">{k}</Td>
                  <Td className="tnum">{v}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          {code && (
            <details className="rounded-xl border border-line bg-surface-2 px-3 py-2" open>
              <summary className="cursor-pointer text-[13px] font-medium text-ink">代码快照</summary>
              <pre className="mt-2 max-h-52 overflow-auto font-mono text-xs leading-relaxed text-muted">{code}</pre>
            </details>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
