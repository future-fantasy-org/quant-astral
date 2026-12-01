import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { apiRequest } from '@/lib/api'
import { cn, fmtPct, fmtTime, signColor } from '@/lib/utils'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, EmptyState, KpiStrip, MarketBadge, StatusBadge } from '@/components/ui/primitives'
import { SelectBox } from '@/components/ui/overlays'
import { EquityChart, MultiLineChart } from '@/components/charts/Charts'
import type { FactorRunDetail, StrategyRunDetail, StrategyRunSummary } from '@/types/api'

interface HistoryAsset {
  strategy_id?: string
  factor_id?: string
  id?: string
  name: string
  market: string
  reference_market?: string
  run_count: number
  last_run_at?: string
  updated_at?: string
}

export function HistoryPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const targetRunId = searchParams.get('run_id') || ''
  const [kind, setKind] = useState<'strategy' | 'factor'>('strategy')
  const [assets, setAssets] = useState<HistoryAsset[]>([])
  const [selectedAssetId, setSelectedAssetId] = useState<string>('')
  const [runs, setRuns] = useState<any[]>([])
  const [selectedStratRun, setSelectedStratRun] = useState<StrategyRunDetail | null>(null)
  const [selectedFactorRun, setSelectedFactorRun] = useState<FactorRunDetail | null>(null)
  const [sortBy, setSortBy] = useState('created_at')

  useEffect(() => {
    if (!targetRunId) return
    apiRequest<StrategyRunDetail>(`/strategy-runs/${targetRunId}`)
      .then((sr) => {
        if (sr?.strategy_id) {
          setKind('strategy')
          setSelectedAssetId(sr.strategy_id)
          setSelectedStratRun(sr)
        }
      })
      .catch(() => {
        apiRequest<FactorRunDetail & { factor_id?: string }>(`/factor-runs/${targetRunId}`)
          .then((fr) => {
            if (fr?.factor_id) {
              setKind('factor')
              setSelectedAssetId(fr.factor_id)
              setSelectedFactorRun(fr)
            }
          })
          .catch(() => {})
      })
  }, [targetRunId])

  const loadAssets = useCallback(async () => {
    try {
      const url = kind === 'strategy' ? '/run-history/strategies/page?limit=50' : '/run-history/factors/page?limit=50'
      const res = await apiRequest<{ items: HistoryAsset[] }>(url)
      const list = res.items || []
      setAssets(list)
      setSelectedAssetId((prev) => {
        if (prev && list.some((a) => (a.strategy_id || a.factor_id || a.id) === prev)) return prev
        const withRuns = list.find((a) => (a.run_count ?? 0) > 0) || list[0]
        return withRuns?.strategy_id || withRuns?.factor_id || withRuns?.id || ''
      })
    } catch {
      setAssets([])
    }
  }, [kind])

  useEffect(() => {
    setSortBy('created_at')
    setSelectedStratRun(null)
    setSelectedFactorRun(null)
    loadAssets()
  }, [loadAssets])

  useEffect(() => {
    if (!selectedAssetId) {
      setRuns([])
      setSelectedStratRun(null)
      setSelectedFactorRun(null)
      return
    }
    const effectiveSort = kind === 'factor' ? 'created_at' : sortBy
    const url =
      kind === 'strategy'
        ? `/run-history/strategy-runs/page?strategy_id=${selectedAssetId}&sort_by=${effectiveSort}&sort_order=desc&limit=30`
        : `/run-history/factor-runs/page?factor_id=${selectedAssetId}&sort_by=${effectiveSort}&sort_order=desc&limit=30`
    apiRequest<{ items: StrategyRunSummary[] }>(url)
      .then((res) => {
        const list = res.items || []
        setRuns(list)
        const pick = (targetRunId && list.find((x) => x.id === targetRunId)) || list[0]
        if (pick) {
          if (kind === 'strategy') {
            setSelectedFactorRun(null)
            apiRequest<StrategyRunDetail>(`/strategy-runs/${pick.id}`)
              .then(setSelectedStratRun)
              .catch(() => setSelectedStratRun(null))
          } else {
            setSelectedStratRun(null)
            apiRequest<FactorRunDetail>(`/factor-runs/${pick.id}`)
              .then(setSelectedFactorRun)
              .catch(() => setSelectedFactorRun(null))
          }
        } else {
          setSelectedStratRun(null)
          setSelectedFactorRun(null)
        }
      })
      .catch(() => setRuns([]))
  }, [selectedAssetId, kind, sortBy])

  const sortOptions =
    kind === 'strategy'
      ? [
          { value: 'created_at', label: '排序：运行时间' },
          { value: 'total_return', label: '排序：累计收益' },
          { value: 'sharpe', label: '排序：夏普比率' },
          { value: 'max_drawdown', label: '排序：最大回撤' },
        ]
      : [{ value: 'created_at', label: '排序：运行时间' }]

  const colors = ['#0D7A51', '#1E7F74', '#8D6A2F', '#C06338', '#C63F30']
  const factorMultiSeries = selectedFactorRun
    ? [
        ...(selectedFactorRun.group_return || []).map((g, idx) => ({
          name: `G${g.group}`,
          color: colors[idx % colors.length],
          data: g.cumulative,
        })),
        ...(selectedFactorRun.return_chart?.long_short?.length
          ? [{ name: '多空组合 (L-S)', color: '#3148A2', dashed: true, data: selectedFactorRun.return_chart.long_short }]
          : []),
      ]
    : []

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 border-b border-border px-4 py-3 sm:px-7 sm:py-4 shrink-0">
        <div className="min-w-0">
          <div className="text-[0.6875rem] font-semibold tracking-[0.12em] uppercase text-muted-foreground">Execution Archive</div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">运行历史</h1>
          <p className="text-xs text-muted-foreground mt-0.5">按策略或因子追溯全部历史回测与分析快照；取消/失败任务缺失指标统一显示为「—」。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto justify-between sm:justify-end">
          <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border">
            <button
              type="button"
              onClick={() => setKind('strategy')}
              className={cn(
                'h-7 px-3 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap',
                kind === 'strategy' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              策略回测
            </button>
            <button
              type="button"
              onClick={() => setKind('factor')}
              className={cn(
                'h-7 px-3 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap',
                kind === 'factor' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              因子分析
            </button>
          </div>
          <SelectBox value={sortBy} onValueChange={setSortBy} options={sortOptions} className="w-36" />
        </div>
      </header>

      {/* Mobile & Tablet Asset Selector (< 1024px) */}
      <div className="lg:hidden border-b border-border bg-card-subtle px-3.5 py-2.5 shrink-0 flex items-center gap-2">
        <span className="text-xs font-semibold text-muted-foreground shrink-0">
          {kind === 'strategy' ? '策略' : '因子'}
        </span>
        {assets.length > 0 ? (
          <SelectBox
            value={selectedAssetId}
            onValueChange={setSelectedAssetId}
            options={assets.map((a) => {
              const aid = a.strategy_id || a.factor_id || a.id || ''
              return { value: aid, label: `${a.name} (${a.run_count ?? 0} 次运行)` }
            })}
            className="flex-1 min-w-0"
          />
        ) : (
          <span className="text-xs text-muted-foreground">暂无运行资产</span>
        )}
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Asset List (Desktop >= 1024px) */}
        <aside className="hidden lg:flex lg:w-[276px] border-r border-border bg-card-subtle/50 flex-col min-h-0 shrink-0">
          <div className="px-4 py-3 border-b border-border text-xs font-semibold">
            {kind === 'strategy' ? '策略列表' : '因子列表'} ({assets.length})
          </div>
          <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
            {assets.map((a) => {
              const aid = a.strategy_id || a.factor_id || a.id || ''
              return (
                <button
                  key={aid}
                  type="button"
                  onClick={() => setSelectedAssetId(aid)}
                  className={cn(
                    'w-full text-left rounded-xl p-3 border transition-colors cursor-pointer',
                    selectedAssetId === aid ? 'bg-accent border-primary/35' : 'border-transparent hover:bg-card'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[0.8125rem] font-semibold truncate">{a.name}</span>
                    <MarketBadge market={a.market} refMarket={a.reference_market} />
                  </div>
                  <div className="flex items-center justify-between text-[0.6875rem] text-muted-foreground font-mono mt-1">
                    <span>{a.run_count ?? 0} 次运行</span>
                    <span>{fmtTime(a.last_run_at || a.updated_at)}</span>
                  </div>
                </button>
              )
            })}
            {assets.length === 0 && <EmptyState title="暂无运行资产" description="运行回测或因子分析后将自动归档在此。" />}
          </div>
        </aside>

        {/* Right Runs & Inspector */}
        <section className="flex-1 min-w-0 overflow-y-auto p-3.5 sm:p-5 flex flex-col gap-4 bg-background">
          {runs.length === 0 ? (
            <Card>
              <EmptyState
                icon={<Icon name="clock" size={20} />}
                title="该资产尚无运行记录"
                description="可切换左侧其他资产，或前往对应详情页发起新的回测/因子分析。"
                action={
                  selectedAssetId ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => navigate(kind === 'strategy' ? `/strategies/${selectedAssetId}` : `/factors/${selectedAssetId}`)}
                    >
                      前往详情页运行 →
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          ) : (
            <>
              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      {kind === 'strategy' ? (
                        <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                          <th className="text-left px-4 py-2.5 font-medium">运行 ID / 时间</th>
                          <th className="text-left px-3 py-2.5 font-medium">状态</th>
                          <th className="text-right px-3 py-2.5 font-medium">累计收益</th>
                          <th className="text-right px-3 py-2.5 font-medium">夏普比率</th>
                          <th className="text-right px-3 py-2.5 font-medium">最大回撤</th>
                          <th className="text-right px-4 py-2.5 font-medium">操作</th>
                        </tr>
                      ) : (
                        <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                          <th className="text-left px-4 py-2.5 font-medium">分析 ID / 时间</th>
                          <th className="text-left px-3 py-2.5 font-medium">状态</th>
                          <th className="text-right px-3 py-2.5 font-medium">IC 均值</th>
                          <th className="text-right px-3 py-2.5 font-medium">ICIR</th>
                          <th className="text-right px-3 py-2.5 font-medium">多空年化</th>
                          <th className="text-right px-4 py-2.5 font-medium">操作</th>
                        </tr>
                      )}
                    </thead>
                    <tbody className="divide-y divide-border whitespace-nowrap">
                      {runs.map((r) => {
                        const isSelected =
                          kind === 'strategy' ? selectedStratRun?.id === r.id : selectedFactorRun?.id === r.id
                        const fm = r.factor_data || r.metrics || {}
                        return (
                          <tr
                            key={r.id}
                            onClick={() => {
                              if (kind === 'strategy') {
                                apiRequest<StrategyRunDetail>(`/strategy-runs/${r.id}`).then(setSelectedStratRun).catch(() => {})
                              } else {
                                apiRequest<FactorRunDetail>(`/factor-runs/${r.id}`).then(setSelectedFactorRun).catch(() => {})
                              }
                            }}
                            className={cn('hover:bg-card-subtle cursor-pointer transition-colors', isSelected && 'bg-accent/60')}
                          >
                            <td className="px-4 py-2.5 font-mono">
                              <div className="font-medium text-foreground">{r.id.slice(0, 14)}</div>
                              <div className="text-[0.6875rem] text-muted-foreground">{fmtTime(r.created_at)}</div>
                            </td>
                            <td className="px-3 py-2.5">
                              <StatusBadge status={r.status} />
                            </td>
                            {kind === 'strategy' ? (
                              <>
                                <td className={cn('px-3 py-2.5 text-right font-mono tabular-nums', signColor(r.metrics?.total_return))}>
                                  {fmtPct(r.metrics?.total_return, 2, true)}
                                </td>
                                <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                  {r.metrics?.sharpe != null ? r.metrics.sharpe.toFixed(2) : '—'}
                                </td>
                                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-neg">
                                  {fmtPct(r.metrics?.max_drawdown, 2, true, false)}
                                </td>
                              </>
                            ) : (
                              <>
                                <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                  {fm.ic_mean != null ? `${fm.ic_mean >= 0 ? '+' : ''}${Number(fm.ic_mean).toFixed(4)}` : '—'}
                                </td>
                                <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                  {fm.icir != null ? Number(fm.icir).toFixed(2) : '—'}
                                </td>
                                <td className={cn('px-3 py-2.5 text-right font-mono tabular-nums', signColor(fm.long_short_annual))}>
                                  {fmtPct(fm.long_short_annual, 2, true)}
                                </td>
                              </>
                            )}
                            <td className="px-4 py-2.5 text-right">
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  navigate(kind === 'strategy' ? `/strategies/${selectedAssetId}` : `/factors/${selectedAssetId}`)
                                }}
                              >
                                打开详情 →
                              </Button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              {kind === 'strategy' && selectedStratRun && (
                <Card className="p-5 flex flex-col gap-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">{selectedStratRun.id}</span>
                      <StatusBadge status={selectedStratRun.status} />
                      {selectedStratRun.data_version && <Badge variant="ok">{selectedStratRun.data_version}</Badge>}
                    </div>
                    <Button size="xs" variant="secondary" onClick={() => navigate(`/strategies/${selectedStratRun.strategy_id}`)}>
                      <Icon name="externalLink" size={12} /> 在策略详情打开
                    </Button>
                  </div>
                  <KpiStrip
                    cols={5}
                    items={[
                      { label: '累计收益', value: fmtPct(selectedStratRun.metrics?.total_return, 2, true), valueClass: signColor(selectedStratRun.metrics?.total_return) },
                      { label: '年化收益', value: fmtPct(selectedStratRun.metrics?.annual_return, 2, true), valueClass: signColor(selectedStratRun.metrics?.annual_return) },
                      { label: '最大回撤', value: fmtPct(selectedStratRun.metrics?.max_drawdown, 2, true, false), valueClass: 'text-neg' },
                      { label: '夏普比率', value: selectedStratRun.metrics?.sharpe != null ? selectedStratRun.metrics.sharpe.toFixed(2) : '—' },
                      { label: '交易笔数', value: selectedStratRun.metrics?.trade_count != null ? String(selectedStratRun.metrics.trade_count) : '—' },
                    ]}
                  />
                  {selectedStratRun.equity && selectedStratRun.equity.length > 0 && (
                    <EquityChart data={selectedStratRun.equity} height={220} />
                  )}
                </Card>
              )}

              {kind === 'factor' && selectedFactorRun && (
                <Card className="p-5 flex flex-col gap-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">{selectedFactorRun.id}</span>
                      <StatusBadge status={selectedFactorRun.status} />
                    </div>
                    <Button size="xs" variant="secondary" onClick={() => navigate(`/factors/${selectedAssetId}`)}>
                      <Icon name="externalLink" size={12} /> 在因子详情打开
                    </Button>
                  </div>
                  <KpiStrip
                    cols={5}
                    items={[
                      {
                        label: 'IC 均值',
                        value:
                          selectedFactorRun.factor_data?.ic_mean != null
                            ? `${selectedFactorRun.factor_data.ic_mean >= 0 ? '+' : ''}${selectedFactorRun.factor_data.ic_mean.toFixed(4)}`
                            : '—',
                      },
                      {
                        label: 'Rank IC',
                        value:
                          selectedFactorRun.factor_data?.rank_ic_mean != null
                            ? `${selectedFactorRun.factor_data.rank_ic_mean >= 0 ? '+' : ''}${selectedFactorRun.factor_data.rank_ic_mean.toFixed(4)}`
                            : '—',
                      },
                      {
                        label: 'ICIR',
                        value: selectedFactorRun.factor_data?.icir != null ? selectedFactorRun.factor_data.icir.toFixed(2) : '—',
                      },
                      {
                        label: '单调性得分',
                        value:
                          selectedFactorRun.factor_data?.monotonicity != null
                            ? `${(selectedFactorRun.factor_data.monotonicity * 100).toFixed(1)}%`
                            : '—',
                      },
                      {
                        label: '多空年化收益',
                        value: fmtPct(selectedFactorRun.factor_data?.long_short_annual, 2, true),
                        valueClass: signColor(selectedFactorRun.factor_data?.long_short_annual),
                      },
                    ]}
                  />
                  {factorMultiSeries.length > 0 && <MultiLineChart seriesList={factorMultiSeries} height={220} />}
                </Card>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  )
}
