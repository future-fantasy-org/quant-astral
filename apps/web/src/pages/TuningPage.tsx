import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiRequest } from '@/lib/api'
import { cn, fmtPct, signColor } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, EmptyState, Input, MarketBadge, Progress, StatusBadge } from '@/components/ui/primitives'
import { Dialog, DialogContent, SelectBox } from '@/components/ui/overlays'
import { MultiLineChart } from '@/components/charts/Charts'
import type { StrategyCard, StrategyDetail, StrategyRunDetail, TuningTaskDetail } from '@/types/api'

export function TuningPage() {
  const navigate = useNavigate()
  const { pushToast, fetchGlobalStatus } = useAppStore()
  const [strategies, setStrategies] = useState<StrategyCard[]>([])
  const [selectedStratId, setSelectedStratId] = useState<string>('')
  const [tasks, setTasks] = useState<{ id: string; status: string; objective: string; created_at?: string }[]>([])
  const [taskDetail, setTaskDetail] = useState<TuningTaskDetail | null>(null)

  const [objective, setObjective] = useState<'sharpe' | 'total_return' | 'calmar'>('sharpe')
  const [paramKey, setParamKey] = useState('fast_window')
  const [paramVals, setParamVals] = useState('5, 10, 15, 20')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [highlightedRunId, setHighlightedRunId] = useState<string | null>(null)
  const [runEquities, setRunEquities] = useState<Record<string, { ts: string; value: number }[]>>({})

  useEffect(() => {
    if (!taskDetail) {
      setRunEquities({})
      return
    }
    const targetIds = Array.from(
      new Set(
        [
          taskDetail.baseline_run_id,
          taskDetail.best_run_id,
          highlightedRunId,
          ...taskDetail.candidates.filter((c) => c.status === 'succeeded').slice(0, 6).map((c) => c.run_id),
        ].filter(Boolean) as string[]
      )
    )
    Promise.all(
      targetIds.map(async (rid) => {
        try {
          const rd = await apiRequest<StrategyRunDetail>(`/strategy-runs/${rid}`)
          if (!rd?.equity?.length) return [rid, null] as const
          const base = rd.equity[0].equity || 1
          return [
            rid,
            rd.equity.map((pt) => ({ ts: pt.ts, value: Number((((pt.equity - base) / base) * 100).toFixed(2)) })),
          ] as const
        } catch {
          return [rid, null] as const
        }
      })
    ).then((pairs) => {
      const map: Record<string, { ts: string; value: number }[]> = {}
      for (const [rid, pts] of pairs) {
        if (pts) map[rid] = pts
      }
      setRunEquities(map)
    })
  }, [taskDetail, highlightedRunId])

  useEffect(() => {
    apiRequest<{ items: StrategyCard[] }>('/strategy/page?limit=50')
      .then((res) => {
        const list = res.items || []
        setStrategies(list)
        if (list[0]) setSelectedStratId(list[0].id)
      })
      .catch(() => {})
  }, [])

  const loadTasks = useCallback(async (sid: string) => {
    if (!sid) return
    try {
      // Auto-sync parameter key from the strategy's actual STRATEGY_PARAMS
      apiRequest<StrategyDetail>(`/strategy/${sid}`)
        .then((st) => {
          const sp = st?.parameters?.strategy || {}
          const numericKey = Object.keys(sp).find((k) => typeof sp[k] === 'number')
          if (numericKey) {
            setParamKey(numericKey)
          } else if (st?.code) {
            const m = st.code.match(/["']([a-zA-Z_]\w*)["']\s*:\s*\d+/)
            if (m?.[1]) setParamKey(m[1])
          }
        })
        .catch(() => {})
      const res = await apiRequest<{ items: any[] } | any[]>(`/strategy/${sid}/parameter-tunings`)
      const list = Array.isArray(res) ? res : res.items || []
      setTasks(list)
      if (list[0]?.id) {
        const detail = await apiRequest<TuningTaskDetail>(`/strategy-parameter-tunings/${list[0].id}`)
        setTaskDetail(detail)
      } else {
        setTaskDetail(null)
      }
    } catch {
      setTasks([])
      setTaskDetail(null)
    }
  }, [])

  useEffect(() => {
    if (selectedStratId) loadTasks(selectedStratId)
  }, [selectedStratId, loadTasks])

  // Auto-poll active tuning task until all candidates finish
  useEffect(() => {
    if (!taskDetail?.id || (taskDetail.status !== 'running' && taskDetail.status !== 'queued')) return
    const timer = window.setInterval(async () => {
      try {
        const d = await apiRequest<TuningTaskDetail>(`/strategy-parameter-tunings/${taskDetail.id}`)
        setTaskDetail(d)
        if (d.status !== 'running' && d.status !== 'queued') {
          fetchGlobalStatus()
        }
      } catch {}
    }, 2000)
    return () => window.clearInterval(timer)
  }, [taskDetail?.id, taskDetail?.status, fetchGlobalStatus])

  const parsedValues = paramVals
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (Number.isNaN(Number(s)) ? s : Number(s)))

  const handleStartTuning = async () => {
    if (!selectedStratId || !paramKey.trim() || !parsedValues.length) return
    setSubmitting(true)
    try {
      const res = await apiRequest<{ tuning_id: string }>(`/strategy/${selectedStratId}/parameter-tunings`, {
        method: 'POST',
        idempotencyKey: `tun-${selectedStratId}-${Date.now()}`,
        body: { objective, param_space: { [paramKey.trim()]: parsedValues }, max_candidates: 63 },
      })
      setConfirmOpen(false)
      pushToast({ title: '调优任务已提交', description: `任务 ID: ${res.tuning_id.slice(0, 12)}`, variant: 'success' })
      setTimeout(() => {
        loadTasks(selectedStratId)
        fetchGlobalStatus()
      }, 1200)
    } catch (err: any) {
      pushToast({ title: '发起调优失败', description: err.message, variant: 'error' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleApplyCandidate = async (runId: string) => {
    if (!taskDetail) return
    try {
      await apiRequest(`/strategy-parameter-tunings/${taskDetail.id}/runs/${runId}/apply`, { method: 'POST' })
      pushToast({ title: '参数已写回 STRATEGY_PARAMS', description: '应用参数与保存正式版本为独立步骤，请前往策略详情复核并保存版本', variant: 'success' })
      loadTasks(selectedStratId)
    } catch (err: any) {
      pushToast({ title: '应用参数失败', description: err.message, variant: 'error' })
    }
  }

  const pct = taskDetail && taskDetail.total > 0 ? Math.round((taskDetail.finished / taskDetail.total) * 100) : 0

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-3 sm:gap-4 border-b border-border px-4 py-3 sm:px-7 sm:py-4 shrink-0">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold tracking-[0.12em] uppercase text-muted-foreground">Parameter Optimization</div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">调优任务</h1>
          <p className="text-xs text-muted-foreground mt-0.5">围绕既有策略参数开展多组合寻优（上限 63 组候选 + 1 组基准）；应用参数不会自动保存正式版本。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selectedStratId && (
            <Button variant="secondary" size="sm" onClick={() => navigate(`/strategies/${selectedStratId}`)}>
              <Icon name="code" size={13} /> 打开对应策略
            </Button>
          )}
          <Button size="sm" disabled={!selectedStratId} onClick={() => setConfirmOpen(true)}>
            <Icon name="play" size={13} /> 发起参数调优
          </Button>
        </div>
      </header>

      {/* Mobile & Tablet Strategy Selector (< 1024px) */}
      <div className="lg:hidden border-b border-border bg-card-subtle px-3.5 py-2.5 shrink-0 flex items-center gap-2">
        <span className="text-xs font-semibold text-muted-foreground shrink-0">策略</span>
        {strategies.length > 0 ? (
          <SelectBox
            value={selectedStratId}
            onValueChange={setSelectedStratId}
            options={strategies.map((s) => ({
              value: s.id,
              label: `[${s.market === 'futures' ? '期货' : s.reference_market === 'etf' ? 'ETF' : '股票'}] ${s.name}`,
            }))}
            className="flex-1 min-w-0"
          />
        ) : (
          <span className="text-xs text-muted-foreground">暂无可用策略</span>
        )}
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Strategy Selector (Desktop >= 1024px) */}
        <aside className="hidden lg:flex lg:w-[290px] border-r border-border bg-card flex-col min-h-0 shrink-0">
          <div className="px-4 py-3 border-b border-border text-xs font-semibold">策略资产 ({strategies.length})</div>
          <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
            {strategies.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedStratId(s.id)}
                className={cn(
                  'w-full text-left rounded-xl p-3 border transition-colors cursor-pointer',
                  selectedStratId === s.id ? 'bg-accent border-primary/35' : 'border-transparent hover:bg-card-subtle'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold truncate">{s.name}</span>
                  <MarketBadge market={s.market} refMarket={s.reference_market} />
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* Right Workspace */}
        <section className="flex-1 min-w-0 overflow-y-auto p-3.5 sm:p-6 flex flex-col gap-4 bg-background">
          {/* Config Card */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="p-4 lg:col-span-2 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold">参数空间与优化目标</h3>
                <Badge variant="neutral" className="font-mono">{parsedValues.length} 组候选 + 1 基准</Badge>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div className="min-w-0">
                  <label className="text-[0.6875rem] text-muted-foreground block mb-1 truncate">参数键名 (STRATEGY_PARAMS)</label>
                  <Input value={paramKey} onChange={(e) => setParamKey(e.target.value)} className="h-8 font-mono text-xs" />
                </div>
                <div className="min-w-0">
                  <label className="text-[0.6875rem] text-muted-foreground block mb-1 truncate">候选值列表 (逗号分隔)</label>
                  <Input value={paramVals} onChange={(e) => setParamVals(e.target.value)} className="h-8 font-mono text-xs" />
                </div>
                <div className="min-w-0">
                  <label className="text-[0.6875rem] text-muted-foreground block mb-1 truncate">优化目标</label>
                  <SelectBox
                    value={objective}
                    onValueChange={(v) => setObjective(v as any)}
                    options={[
                      { value: 'sharpe', label: '夏普比率 (最大化)' },
                      { value: 'total_return', label: '累计收益 (最大化)' },
                      { value: 'calmar', label: '卡玛比率 (最大化)' },
                    ]}
                    className="w-full"
                  />
                </div>
              </div>
            </Card>

            <Card className="p-4 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold">算力与进度</h3>
                {taskDetail && <StatusBadge status={taskDetail.status} />}
              </div>
              <div className="flex items-baseline justify-between font-mono">
                <span className="text-xs text-muted-foreground">预计消耗</span>
                <span className="text-base font-semibold text-brass">{parsedValues.length * 20} 算力点</span>
              </div>
              {taskDetail && (
                <div className="flex flex-col gap-1">
                  <div className="flex justify-between text-[11px] text-muted-foreground font-mono">
                    <span>已完成 {taskDetail.finished} / {taskDetail.total}</span>
                    <span>{pct}%</span>
                  </div>
                  <Progress value={pct} />
                </div>
              )}
            </Card>
          </div>

          {/* Candidates Table */}
          {taskDetail ? (
            <Card className="p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <h3 className="text-[13.5px] font-semibold">候选组合结果对比</h3>
                  <SelectBox
                    value={taskDetail.id}
                    onValueChange={async (val) => {
                      const d = await apiRequest<TuningTaskDetail>(`/strategy-parameter-tunings/${val}`)
                      setTaskDetail(d)
                    }}
                    options={tasks.map((t) => ({ value: t.id, label: `${t.id.slice(0, 12)} · ${t.objective}` }))}
                    className="h-7 font-mono max-w-full"
                  />
                </div>
                <Button variant="ghost" size="xs" onClick={() => loadTasks(selectedStratId)}>
                  <Icon name="refresh" size={12} /> 刷新进度
                </Button>
              </div>

              {taskDetail.unused_params && taskDetail.unused_params.length > 0 && (
                <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
                  注意：检测到参数 <code className="font-mono">{taskDetail.unused_params.join(', ')}</code> 未在策略正文代码中被引用，可能导致各候选结果一致。
                </div>
              )}

              {Object.keys(runEquities).length > 0 && (() => {
                const seriesList: { name: string; color: string; dashed?: boolean; data: { ts: string; value: number }[] }[] = []
                const labelOf = (rid: string) => {
                  const c = taskDetail.candidates.find((x) => x.run_id === rid)
                  const p = Object.entries(c?.candidate_params || {}).map(([k, v]) => `${k}=${v}`).join(' ')
                  if (rid === taskDetail.baseline_run_id) return '基准配置'
                  if (rid === taskDetail.best_run_id) return `最优 (${p || rid.slice(0, 8)})`
                  return p || rid.slice(0, 8)
                }
                for (const [rid, pts] of Object.entries(runEquities)) {
                  if (rid === taskDetail.best_run_id || rid === taskDetail.baseline_run_id || rid === highlightedRunId) continue
                  seriesList.push({ name: labelOf(rid), color: 'rgba(130,138,158,0.4)', data: pts })
                }
                if (taskDetail.baseline_run_id && runEquities[taskDetail.baseline_run_id]) {
                  seriesList.push({ name: '基准配置', color: '#8A90A0', dashed: true, data: runEquities[taskDetail.baseline_run_id] })
                }
                if (taskDetail.best_run_id && runEquities[taskDetail.best_run_id]) {
                  seriesList.push({ name: labelOf(taskDetail.best_run_id), color: '#3148A2', data: runEquities[taskDetail.best_run_id] })
                }
                if (highlightedRunId && highlightedRunId !== taskDetail.best_run_id && runEquities[highlightedRunId]) {
                  seriesList.push({ name: `选中对比 · ${labelOf(highlightedRunId)}`, color: '#C06338', data: runEquities[highlightedRunId] })
                }
                return (
                  <div className="rounded-xl border border-border bg-card-subtle p-3.5">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-semibold">候选收益曲线对比</span>
                      <span className="text-[11px] text-muted-foreground">点击下方任意候选行即可在图中高亮对比</span>
                    </div>
                    <MultiLineChart seriesList={seriesList} height={220} />
                  </div>
                )
              })()}

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                      <th className="text-left px-3 py-2 font-medium">候选参数</th>
                      <th className="text-left px-3 py-2 font-medium">状态</th>
                      <th className="text-right px-3 py-2 font-medium">累计收益</th>
                      <th className="text-right px-3 py-2 font-medium">夏普</th>
                      <th className="text-right px-3 py-2 font-medium">最大回撤</th>
                      <th className="text-right px-3 py-2 font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border whitespace-nowrap">
                    {taskDetail.candidates.map((c) => {
                      const isHi = highlightedRunId === c.run_id
                      return (
                      <tr
                        key={c.run_id}
                        onClick={() => c.status === 'succeeded' && setHighlightedRunId((prev) => (prev === c.run_id ? null : c.run_id))}
                        className={cn(
                          'transition-colors',
                          c.status === 'succeeded' && 'cursor-pointer',
                          isHi ? 'bg-warn-soft/70' : 'hover:bg-card-subtle'
                        )}
                      >
                        <td className="px-3 py-2.5 font-mono text-[11.5px]">
                          {Object.entries(c.candidate_params || {}).map(([k, v]) => `${k}=${v}`).join(' · ') || '基准配置'}
                          {c.run_id === taskDetail.best_run_id && <Badge variant="brass" className="ml-2">最优</Badge>}
                          {c.run_id === taskDetail.baseline_run_id && <Badge variant="neutral" className="ml-2">基准</Badge>}
                          {isHi && <Badge variant="warn" className="ml-2">已高亮</Badge>}
                        </td>
                        <td className="px-3 py-2.5"><StatusBadge status={c.status} /></td>
                        <td className={cn('px-3 py-2.5 text-right font-mono tabular-nums', signColor(c.metrics?.total_return))}>
                          {fmtPct(c.metrics?.total_return, 2, true)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold">
                          {c.metrics?.sharpe != null ? c.metrics.sharpe.toFixed(2) : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-neg">
                          {fmtPct(c.metrics?.max_drawdown, 2, true, false)}
                        </td>
                        <td className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                          {c.status === 'succeeded' && c.run_id !== taskDetail.baseline_run_id ? (
                            <Button variant="soft" size="xs" onClick={() => handleApplyCandidate(c.run_id)}>
                              {c.applied_at ? '已应用' : '应用此参数'}
                            </Button>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : (
            <Card>
              <EmptyState icon={<Icon name="sliders" size={20} />} title="该策略尚无调优任务" description="配置参数空间后点击右上角「发起参数调优」开始寻优。" />
            </Card>
          )}
        </section>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent title="确认开始参数调优" size="sm">
          <div className="flex flex-col gap-3.5 text-xs">
            <p className="text-muted-foreground">
              将评估 <strong className="text-foreground font-mono">{parsedValues.length}</strong> 组候选 + 1 组基准，预计消耗{' '}
              <strong className="text-brass font-mono">{parsedValues.length * 20}</strong> 算力点。调优结果默认不自动覆写策略代码。
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setConfirmOpen(false)}>取消</Button>
              <Button size="sm" disabled={submitting} onClick={handleStartTuning}>{submitting ? '提交中...' : '确认并开始'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
