import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Loader2, RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import type { Market, Page, StrategyMetrics, TuningCandidate, TuningList, TuningStrategyCard, TuningTask } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { MarketBadge } from '@/components/MarketBadge'
import { StatusBadge } from '@/components/StatusBadge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input, Select, Field } from '@/components/ui/input'
import { Table, Td, Th, Tr } from '@/components/ui/table'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { Progress } from '@/components/ui/progress'
import { Chart, chartColors, seriesPalette } from '@/components/Chart'
import { toast } from '@/components/ui/toast'
import { fmtDateTime, fmtNum, fmtPctPlain } from '@/lib/format'

export default function TuningPage() {
  const [strategies, setStrategies] = useState<TuningStrategyCard[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [market, setMarket] = useState<'all' | Market>('all')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [selectedStrategy, setSelectedStrategy] = useState<string | null>(null)
  const [tasks, setTasks] = useState<TuningList[] | null>(null)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [task, setTask] = useState<TuningTask | null>(null)
  const [taskLoading, setTaskLoading] = useState(false)
  const [applyTarget, setApplyTarget] = useState<TuningCandidate | null>(null)
  const [applying, setApplying] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)

  const [searchParams] = useSearchParams()

  useEffect(() => {
    const t = setTimeout(() => setSearch(q), 250)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    const preset = searchParams.get('strategy')
    if (preset) setSelectedStrategy(preset)
  }, [searchParams])

  useEffect(() => {
    setStrategies(null)
    api
      .get<Page<TuningStrategyCard>>('/strategy-parameter-tunings/page', {
        offset: 0,
        limit: 60,
        market: market === 'all' ? undefined : market,
        q: search || undefined,
      })
      .then((p) => {
        setStrategies(p.items)
        setSelectedStrategy((cur) => cur ?? p.items[0]?.strategy_id ?? null)
      })
      .catch(setError)
  }, [market, search])

  useEffect(() => {
    if (!selectedStrategy) {
      setTasks([])
      return
    }
    api
      .get<{ items: TuningList[]; total: number }>(`/strategy/${selectedStrategy}/parameter-tunings`)
      .then((res) => {
        const list = res.items ?? []
        setTasks(list)
        setSelectedTaskId(list[0]?.id ?? null)
      })
      .catch(() => setTasks([]))
  }, [selectedStrategy])

  const loadTask = useCallback(async (tid: string | null, quiet = false) => {
    if (!tid) {
      setTask(null)
      return
    }
    if (!quiet) setTaskLoading(true)
    try {
      setTask(await api.get<TuningTask>(`/strategy-parameter-tunings/${tid}`))
    } catch (e) {
      if (!quiet) toast.error((e as Error).message)
    } finally {
      setTaskLoading(false)
    }
  }, [])

  useEffect(() => {
    setSelectedTaskId(tasks?.[0]?.id ?? null)
  }, [tasks])
  useEffect(() => {
    void loadTask(selectedTaskId)
  }, [selectedTaskId, loadTask])

  // 活跃任务轮询
  useEffect(() => {
    if (!task || !['queued', 'running'].includes(task.status)) return
    const t = setInterval(() => void loadTask(selectedTaskId, true), 5000)
    return () => clearInterval(t)
  }, [task, selectedTaskId, loadTask])

  const apply = async () => {
    if (!task || !applyTarget) return
    setApplying(true)
    try {
      await api.post(`/strategy-parameter-tunings/${task.id}/runs/${applyTarget.run_id}/apply`)
      toast.success('候选参数已写入策略 STRATEGY_PARAMS（应用参数 ≠ 保存版本，请回测后再保存版本）')
      setApplyTarget(null)
      void loadTask(selectedTaskId, true)
    } catch (e) {
      const msg = (e as Error).message
      if (msg.includes('冲突') || (e as { code?: number }).code === 40901) {
        toast.error('应用失败：策略源码在调优后已修改（快照冲突），请重新发起调优', true)
      } else {
        toast.error(msg)
      }
    } finally {
      setApplying(false)
    }
  }

  const cancelTask = async () => {
    if (!task) return
    try {
      await api.post(`/strategy-parameter-tunings/${task.id}/cancel`)
      toast.info('已请求取消任务')
      setTimeout(() => void loadTask(selectedTaskId, true), 800)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const equityOption = useMemo(() => {
    if (!task?.candidates?.length) return null
    const finished = task.candidates.filter((c) => c.status === 'succeeded' && c.equity_thumbnail?.length)
    if (!finished.length) return null
    const len = Math.max(...finished.map((c) => c.equity_thumbnail!.length))
    return {
      grid: { left: 8, right: 12, top: 30, bottom: 24, containLabel: true },
      tooltip: { trigger: 'axis' as const },
      legend: { top: 0, type: 'scroll', textStyle: { color: chartColors.text, fontSize: 10 } },
      xAxis: { type: 'category' as const, show: false, data: Array.from({ length: len }, (_, i) => `${i}`) },
      yAxis: { type: 'value' as const, scale: true, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
      series: finished.slice(0, 10).map((c, i) => ({
        name: c.run_id === task.baseline_run_id ? '基准' : `候选${i}`,
        type: 'line' as const,
        showSymbol: false,
        data: c.equity_thumbnail!.map((p) => p.equity),
        lineStyle: { width: 1.4, color: seriesPalette[i % seriesPalette.length], ...(c.run_id === task.baseline_run_id ? { type: 'dashed' as const } : {}) },
        itemStyle: { color: seriesPalette[i % seriesPalette.length] },
      })),
    }
  }, [task])

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader
        title="调优任务"
        description="针对策略既有参数批量试验候选组合，比较净值与指标后将选中参数写回 STRATEGY_PARAMS。"
        actions={
          selectedStrategy && (
            <Button variant="default" size="sm" onClick={() => setCreateOpen(true)}>
              <SlidersHorizontal /> 发起调优
            </Button>
          )
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
        {/* 左：策略列表 */}
        <div className="rounded-2xl border border-line bg-surface">
          <div className="grid gap-2 border-b border-line p-2.5">
            <Select value={market} onChange={(e) => setMarket(e.target.value as 'all' | Market)} aria-label="市场筛选">
              <option value="all">全部市场</option>
              <option value="stock">股票</option>
              <option value="futures">期货</option>
            </Select>
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted/60" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索策略" className="h-8 pl-7 text-xs" />
            </div>
          </div>
          <div className="max-h-[60dvh] overflow-y-auto p-1.5">
            {error ? (
              <ErrorPane error={error} />
            ) : strategies == null ? (
              <LoadingPane />
            ) : strategies.length === 0 ? (
              <EmptyPane title="暂无可调优策略" hint="先在策略库创建并回测一个策略" />
            ) : (
              <ul className="grid gap-0.5">
                {strategies.map((s) => (
                  <li key={s.strategy_id}>
                    <button
                      onClick={() => setSelectedStrategy(s.strategy_id)}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors',
                        selectedStrategy === s.strategy_id ? 'bg-accent-tint font-medium text-accent-strong' : 'text-muted hover:bg-surface-3 hover:text-ink',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{s.name}</span>
                      <MarketBadge market={s.market} />
                      {s.run_count > 0 && <span className="tnum text-xs text-muted/70">{s.run_count} 次</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* 右：任务详情 */}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-muted">调优历史</span>
              <Select
                value={selectedTaskId ?? ''}
                onChange={(e) => setSelectedTaskId(e.target.value)}
                className="w-64"
                aria-label="选择调优任务"
                disabled={!tasks?.length}
              >
                {!tasks?.length && <option value="">暂无任务</option>}
                {tasks?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {fmtDateTime(t.created_at)} · 目标 {t.objective} · {t.finished}/{t.total}
                  </option>
                ))}
              </Select>
              {task && <StatusBadge status={task.status} />}
            </div>
            {task && ['queued', 'running'].includes(task.status) && (
              <Button variant="danger" size="sm" onClick={() => void cancelTask()}>
                取消任务
              </Button>
            )}
            {task && (
              <Button variant="outline" size="sm" onClick={() => void loadTask(selectedTaskId)}>
                <RefreshCw /> 刷新
              </Button>
            )}
          </div>

          {taskLoading ? (
            <LoadingPane className="py-20" />
          ) : !task ? (
            <EmptyPane
              className="py-20"
              title="暂无调优任务"
              hint="点击右上角「发起调优」，为策略的既有参数配置候选组合（基准 1 组 + 候选最多 63 组）"
              action={
                selectedStrategy ? (
                  <Link to={`/strategies/${selectedStrategy}`} className="text-[13px] text-accent hover:underline">
                    先去编辑策略参数 →
                  </Link>
                ) : undefined
              }
            />
          ) : (
            <div className="mt-3 grid gap-4">
              {/* 进度摘要 */}
              <div className="rounded-2xl border border-line bg-surface px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="font-medium text-ink">
                    目标：<b className="text-accent-strong">{task.objective === 'sharpe' ? '夏普比率' : task.objective === 'total_return' ? '总收益' : '卡玛比率'}</b>
                  </span>
                  <span className="tnum text-xs text-muted">
                    候选终态 {task.finished}/{task.total}
                    {task.best_run_id && ' · 已产出最优候选'}
                  </span>
                </div>
                <Progress value={(task.finished / Math.max(1, task.total)) * 100} className="mt-2" />
                {task.unused_params?.length > 0 && (
                  <p className="mt-2 rounded-lg bg-warn-bg px-2.5 py-1.5 text-xs leading-relaxed text-warn">
                    ⚠ 以下参数未在代码中被引用，调整它们不会改变结果：{task.unused_params.join('、')}
                  </p>
                )}
              </div>

              {/* 净值对比 */}
              {equityOption && (
                <section className="rounded-2xl border border-line bg-surface p-4">
                  <h3 className="mb-1.5 text-[13px] font-semibold text-ink">候选净值对比</h3>
                  <Chart option={equityOption} height={280} />
                </section>
              )}

              {/* 候选表 */}
              <section className="rounded-2xl border border-line bg-surface p-4">
                <h3 className="mb-2 text-[13px] font-semibold text-ink">候选组合</h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>参数组合</Th>
                      <Th>目标值</Th>
                      <Th>总收益</Th>
                      <Th>夏普</Th>
                      <Th>回撤</Th>
                      <Th>状态</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {task.candidates.map((c) => {
                      const m = (c.metrics ?? {}) as StrategyMetrics | null
                      return (
                        <Tr key={c.run_id}>
                          <Td className="max-w-64">
                            <code className="block truncate font-mono text-xs text-muted" title={JSON.stringify(c.candidate_params)}>
                              {JSON.stringify(c.candidate_params)}
                            </code>
                          </Td>
                          <Td className="tnum font-medium">{fmtNum(c.objective_value)}</Td>
                          <Td className="tnum">{m?.total_return != null ? fmtPctPlain(m.total_return) : '—'}</Td>
                          <Td className="tnum">{fmtNum(m?.sharpe)}</Td>
                          <Td className="tnum">{m?.max_drawdown != null ? fmtPctPlain(m.max_drawdown) : '—'}</Td>
                          <Td><StatusBadge status={c.status} /></Td>
                          <Td>
                            {c.run_id === task.baseline_run_id ? (
                              <Badge variant="outline">基准</Badge>
                            ) : c.status === 'succeeded' ? (
                              c.applied_at ? (
                                <Badge variant="good">已应用</Badge>
                              ) : (
                                <Button variant="secondary" size="xs" onClick={() => setApplyTarget(c)}>
                                  应用此参数
                                </Button>
                              )
                            ) : (
                              c.error && <span className="text-xs text-down" title={c.error}>失败</span>
                            )}
                          </Td>
                        </Tr>
                      )
                    })}
                  </tbody>
                </Table>
              </section>
            </div>
          )}
        </div>
      </div>

      {/* 应用确认 */}
      {applyTarget && task && (
        <Dialog open onOpenChange={(v) => !v && setApplyTarget(null)}>
          <DialogContent className="w-[min(26rem,calc(100vw-2rem))]">
            <DialogHeader>
              <DialogTitle>应用候选参数</DialogTitle>
            </DialogHeader>
            <DialogBody className="grid gap-3">
              <p className="text-[13px] leading-relaxed text-muted">
                将用下方参数覆盖策略代码中的 <code className="rounded bg-surface-3 px-1">STRATEGY_PARAMS</code> 字典字面量，并使策略修订号 +1。
                <b className="text-ink">应用参数 ≠ 保存版本</b>：如需留档请在策略详情页保存版本。
              </p>
              <pre className="max-h-40 overflow-auto rounded-lg bg-surface-3/70 p-2.5 font-mono text-xs text-ink">
                {JSON.stringify(applyTarget.candidate_params, null, 2)}
              </pre>
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={() => setApplyTarget(null)}>取消</Button>
              <Button variant="default" disabled={applying} onClick={() => void apply()}>
                {applying && <Loader2 className="animate-spin" />}
                应用到策略
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <CreateTuningDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        strategyId={selectedStrategy}
        strategyName={strategies?.find((s) => s.strategy_id === selectedStrategy)?.name}
        sourceParams={task?.source_params}
        onCreated={(tid) => {
          setSelectedTaskId(tid)
          void loadTask(tid)
        }}
      />
    </div>
  )
}

function CreateTuningDialog({
  open,
  onOpenChange,
  strategyId,
  strategyName,
  sourceParams,
  onCreated,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  strategyId: string | null
  strategyName?: string
  sourceParams?: Record<string, unknown>
  onCreated: (tid: string) => void
}) {
  const params = Object.entries(sourceParams ?? {})
  const [objective, setObjective] = useState<'sharpe' | 'total_return' | 'calmar'>('sharpe')
  const [spaces, setSpaces] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)

  const submit = async () => {
    if (!strategyId) return
    setSubmitting(true)
    try {
      const param_space: Record<string, (number | string)[]> = {}
      for (const [k, raw] of Object.entries(spaces)) {
        const values = raw.split(/[,，\s]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n))
        if (values.length) param_space[k] = values
      }
      if (Object.keys(param_space).length === 0) {
        toast.error('请至少为一个参数填写候选值')
        setSubmitting(false)
        return
      }
      const total = Object.values(param_space).reduce((a, v) => a * v.length, 1)
      if (total > 63) {
        toast.error(`候选组合数 ${total} 超过上限 63，请减少候选值`)
        setSubmitting(false)
        return
      }
      const res = await api.post<{ tuning_id: string }>(`/strategy/${strategyId}/parameter-tunings`, {
        objective,
        param_space,
        max_candidates: total,
      })
      toast.success(`调优任务已提交（基准 1 组 + 候选 ${total} 组）`)
      onOpenChange(false)
      onCreated(res.tuning_id)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(30rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>发起参数调优 · {strategyName ?? ''}</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          <Field label="优化目标">
            <Select value={objective} onChange={(e) => setObjective(e.target.value as typeof objective)}>
              <option value="sharpe">夏普比率</option>
              <option value="total_return">总收益</option>
              <option value="calmar">卡玛比率</option>
            </Select>
          </Field>
          <div className="grid gap-2.5">
            <p className="text-[13px] font-medium text-ink">参数候选值</p>
            {params.length === 0 && <p className="text-xs text-muted">策略暂无 STRATEGY_PARAMS 参数；请先在代码中定义。</p>}
            {params.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[110px_1fr] items-center gap-2">
                <code className="truncate rounded bg-surface-3 px-1.5 py-1 font-mono text-xs text-ink" title={`当前值 ${v}`}>
                  {k}
                </code>
                <Input
                  value={spaces[k] ?? ''}
                  onChange={(e) => setSpaces((s) => ({ ...s, [k]: e.target.value }))}
                  placeholder={`候选值，逗号分隔（当前 ${String(v)}），如 5, 10, 20`}
                  className="text-xs"
                />
              </div>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button variant="default" disabled={submitting || params.length === 0} onClick={() => void submit()}>
            {submitting && <Loader2 className="animate-spin" />}
            提交任务
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
