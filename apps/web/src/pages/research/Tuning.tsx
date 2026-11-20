/*
 * 参数调优 —— prototype/sol-6.2/research.js tuning()。
 * 左：策略列表（市场筛选 + 搜索，选中态）
 * 右：任务详情（进度：候选总数/终态数、净值对比多线图、候选表 + 应用、新建调优 dialog ≤63 组）。
 */
import * as React from 'react'
import * as echarts from 'echarts'
import { useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DataTable } from '@/components/ui/table'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input, Select } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'
import type { Page, TuningCandidate, TuningPageItem, TuningTaskDetail, TuningTaskListItem } from '@/types/api'
import {
  Chart,
  Field,
  PALETTE,
  PageHead,
  RunStatusBadge,
  SectionHead,
  isRunActive,
  useApi,
  useInterval,
} from './shared'

const OBJECTIVES: Array<[string, string]> = [
  ['sharpe', '夏普比率'],
  ['total_return', '累计收益'],
  ['calmar', '卡玛比率'],
]

export default function TuningPage() {
  const [searchParams] = useSearchParams()
  const [market, setMarket] = React.useState('')
  const [queryInput, setQueryInput] = React.useState('')
  const [query, setQuery] = React.useState('')
  const [selectedStrategy, setSelectedStrategy] = React.useState<string | null>(searchParams.get('strategy'))

  const strategies = useApi(
    () => api.get<Page<TuningPageItem>>('/strategy-parameter-tunings/page', { market, q: query, limit: 50 }),
    [market, query],
  )
  const strategyItems = strategies.data?.items ?? []
  const strategy = strategyItems.find((item) => item.strategy_id === selectedStrategy) ?? strategyItems[0] ?? null

  const tasks = useApi(
    () =>
      strategy
        ? api.get<{ items: TuningTaskListItem[]; total: number }>(`/strategy/${strategy.strategy_id}/parameter-tunings`)
        : Promise.resolve({ items: [], total: 0 }),
    [strategy?.strategy_id],
  )
  const taskItems = tasks.data?.items ?? []
  const [selectedTaskId, setSelectedTaskId] = React.useState<string | null>(null)
  const task = taskItems.find((item) => item.id === selectedTaskId) ?? taskItems[0] ?? null

  const detail = useApi(
    () => (task ? api.get<TuningTaskDetail>(`/strategy-parameter-tunings/${task.id}`) : Promise.resolve(null)),
    [task?.id],
  )
  const taskDetail = detail.data
  useInterval(() => detail.reload(), !!task && isRunActive(task.status), 4000)

  const [createOpen, setCreateOpen] = React.useState(false)
  const [applyCandidate, setApplyCandidate] = React.useState<TuningCandidate | null>(null)
  const [busy, setBusy] = React.useState(false)

  const candidates = React.useMemo(
    () =>
      (taskDetail?.candidates ?? [])
        .slice()
        .sort((a, b) => (b.objective_value ?? -Infinity) - (a.objective_value ?? -Infinity)),
    [taskDetail],
  )

  const chartOption = React.useMemo<echarts.EChartsOption>(() => {
    const usable = candidates.filter((c) => c.status === 'succeeded' && (c.equity_thumbnail?.length ?? 0) > 1)
    const series = usable.slice(0, 8).map((candidate, index) => {
      const thumb = candidate.equity_thumbnail ?? []
      const base = thumb[0]?.equity || 1
      return {
        name: paramsLabel(candidate),
        type: 'line' as const,
        data: thumb.map((p) => p.equity / base - 1),
        showSymbol: false,
        lineStyle: { width: 1.7, color: PALETTE[index % PALETTE.length] },
        itemStyle: { color: PALETTE[index % PALETTE.length] },
      }
    })
    const dates = usable[0]?.equity_thumbnail?.map((p) => p.ts.slice(0, 10)) ?? []
    return {
      grid: { left: 50, right: 14, top: 14, bottom: 33 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' }, valueFormatter: (v) => `${((v as number) * 100).toFixed(1)}%` },
      legend: { show: series.length > 1, top: 0, textStyle: { fontSize: 10, color: '#646778' }, type: 'scroll' },
      xAxis: { type: 'category', boundaryGap: false, data: dates, axisLabel: { color: '#646778', fontSize: 11 } },
      yAxis: {
        type: 'value',
        axisLabel: { color: '#646778', fontSize: 11, formatter: (v: number) => `${(v * 100).toFixed(0)}%` },
        splitLine: { lineStyle: { color: '#e6e6ef' } },
      },
      series,
    }
  }, [candidates])

  return (
    <div className="grid gap-4">
      <PageHead
        title="调优任务"
        description="比较同一策略的参数组合，并把选中参数写回草稿。"
        actions={
          strategy ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              ＋ 新建调优
            </Button>
          ) : null
        }
      />

      <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(175px,222px)_minmax(0,1fr)]">
        {/* 左：策略列表 */}
        <Card className="grid min-w-0 gap-3">
          <Select value={market} onChange={(e) => setMarket(e.target.value)} aria-label="筛选调优市场">
            <option value="">全部市场</option>
            <option value="stock">A 股</option>
            <option value="futures">期货</option>
          </Select>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              setQuery(queryInput.trim())
            }}
          >
            <Input
              type="search"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="搜索策略"
              aria-label="搜索调优策略"
            />
            <Button type="submit">查找</Button>
          </form>
          {strategies.loading ? (
            <p className="text-sm text-muted">加载策略…</p>
          ) : strategies.error ? (
            <p className="text-sm text-muted">没有可调优的策略（{`${(strategies.error as Error)?.message}`}）。先在策略详情发起一次回测或调优。</p>
          ) : strategyItems.length ? (
            <div className="grid gap-[5px]">
              {strategyItems.map((item) => (
                <button
                  key={item.strategy_id}
                  type="button"
                  className={`cursor-pointer rounded-[9px] px-2 py-2 text-left ${item.strategy_id === strategy?.strategy_id ? 'bg-tint' : 'hover:bg-soft'}`}
                  onClick={() => {
                    setSelectedStrategy(item.strategy_id)
                    setSelectedTaskId(null)
                  }}
                >
                  <strong className="block truncate text-[0.92rem]">{item.name}</strong>
                  <span className="block text-[0.78rem] text-muted">
                    {item.market === 'futures' ? '期货' : 'A 股'} · {item.run_count} 次调优
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">没有匹配的策略。先在策略详情页发起一次回测，再回来创建调优任务。</p>
          )}
        </Card>

        {/* 右：任务详情 */}
        <Card className="grid min-w-0 gap-0">
          <SectionHead
            title={strategy?.name ?? '选择策略'}
            note={task ? `任务 ${task.id.slice(0, 12)} · 创建于 ${formatDateTime(task.created_at)}` : '选择一份策略后创建任务。'}
            right={task ? <RunStatusBadge status={task.status} /> : null}
          />

          {taskItems.length ? (
            <div className="mb-3 flex flex-wrap items-end gap-2">
              <Field label="调优历史" className="min-w-[200px] max-w-[300px] flex-1">
                <Select
                  value={task?.id ?? ''}
                  onChange={(e) => {
                    setSelectedTaskId(e.target.value)
                  }}
                >
                  {taskItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {formatDateTime(item.created_at)} · {item.status} · {OBJECTIVES.find(([k]) => k === item.objective)?.[1] ?? item.objective}
                    </option>
                  ))}
                </Select>
              </Field>
              {taskDetail ? (
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  重新发起
                </Button>
              ) : null}
            </div>
          ) : null}

          {!task ? (
            <div className="grid place-items-center gap-2 py-10 text-center">
              <strong>暂无调优任务</strong>
              <p className="text-sm text-muted">先设置参数候选值范围，再比较同一区间的结果。</p>
              {strategy ? (
                <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                  创建第一个任务
                </Button>
              ) : null}
            </div>
          ) : !taskDetail ? (
            <p className="py-6 text-center text-sm text-muted">加载任务详情…</p>
          ) : (
            <div className="grid gap-3">
              {/* 进度 */}
              <details className="rounded-[10px] border border-line px-3 py-2.5" open={isRunActive(taskDetail.status)}>
                <summary className="cursor-pointer text-[0.85rem] font-semibold">
                  已完成 {taskDetail.finished} / {taskDetail.total} 组 · {taskDetail.status}
                </summary>
                <div className="mt-2.5 grid gap-2">
                  <p className="text-xs text-muted tnum">
                    目标 {OBJECTIVES.find(([k]) => k === taskDetail.objective)?.[1] ?? taskDetail.objective} · 源参数{' '}
                    {paramsInline(taskDetail.source_params ?? {})}
                  </p>
                  {isRunActive(taskDetail.status) ? (
                    <>
                      <progress
                        className="h-2 w-full accent-[var(--accent)]"
                        max={Math.max(1, taskDetail.total)}
                        value={taskDetail.finished}
                        aria-label="调优进度"
                      />
                      <div>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={async () => {
                            try {
                              setBusy(true)
                              await api.post(`/strategy-parameter-tunings/${taskDetail.id}/cancel`)
                              toast('已请求取消任务')
                              detail.reload()
                              tasks.reload()
                            } catch (err) {
                              toast.error((err as Error).message)
                            } finally {
                              setBusy(false)
                            }
                          }}
                        >
                          取消任务
                        </Button>
                      </div>
                    </>
                  ) : null}
                  {taskDetail.best_run_id ? (
                    <p className="text-xs text-muted">
                      最优候选：{candidates.find((c) => c.run_id === taskDetail.best_run_id)?.run_id === taskDetail.best_run_id ? paramsLabel(candidates.find((c) => c.run_id === taskDetail.best_run_id)!) : taskDetail.best_run_id.slice(0, 12)}
                    </p>
                  ) : null}
                </div>
              </details>

              {taskDetail.unused_params?.length ? (
                <p className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-[0.85rem] text-[var(--warn-ink)]">
                  注意：参数 {taskDetail.unused_params.map((p) => `「${p}」`).join('、')} 未在策略代码或引擎默认参数路径中引用，应用后可能不生效。
                </p>
              ) : null}

              {/* 净值对比多线图 */}
              {candidates.some((c) => c.equity_thumbnail?.length) ? (
                <div>
                  <p className="mt-2 mb-1 text-[0.85rem] font-semibold">候选净值对比（相对各自首日归一）</p>
                  <Chart option={chartOption} height={240} ariaLabel="候选净值对比" />
                </div>
              ) : null}

              {/* 候选表 */}
              <DataTable
                headers={['组合', OBJECTIVES.find(([k]) => k === taskDetail.objective)?.[1] ?? '目标值', '累计收益', '最大回撤', '交易笔数', '状态', '操作']}
                rows={candidates.map((candidate) => [
                  <span>
                    <strong className="font-[650]">{paramsLabel(candidate)}</strong>
                    {candidate.run_id === taskDetail.best_run_id ? <Badge>最优</Badge> : null}
                    {candidate.applied_at ? <span className="ml-1 text-xs text-positive">已应用</span> : null}
                  </span>,
                  <span className="tnum">{candidate.objective_value?.toFixed(4) ?? '不可得'}</span>,
                  <span className="tnum">
                    {candidate.metrics?.total_return == null ? '不可得' : `${(candidate.metrics.total_return * 100).toFixed(1)}%`}
                  </span>,
                  <span className="tnum">
                    {candidate.metrics?.max_drawdown == null ? '不可得' : `${(candidate.metrics.max_drawdown * 100).toFixed(1)}%`}
                  </span>,
                  <span className="tnum">{candidate.metrics?.trade_count ?? '不可得'}</span>,
                  <RunStatusBadge status={candidate.status} />,
                  candidate.status === 'succeeded' && !candidate.applied_at ? (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        if (strategy) setSelectedStrategy(strategy.strategy_id)
                        setApplyCandidate(candidate)
                      }}
                    >
                      应用参数
                    </Button>
                  ) : candidate.error ? (
                    <span className="text-xs text-negative">{candidate.error.slice(0, 24)}</span>
                  ) : (
                    <span className="text-xs text-muted">—</span>
                  ),
                ])}
                empty="尚无候选结果"
              />
            </div>
          )}
        </Card>
      </div>

      {/* 新建调优 */}
      {createOpen && strategy ? (
        <CreateTuningDialog
          strategyId={strategy.strategy_id}
          strategyName={strategy.name}
          sourceParams={(taskDetail?.source_params ?? {})}
          onClose={() => setCreateOpen(false)}
          onCreated={(tid) => {
            setCreateOpen(false)
            setSelectedTaskId(tid)
            tasks.reload()
            detail.reload()
          }}
        />
      ) : null}

      {/* 应用确认 */}
      {applyCandidate ? (
        <Dialog open onOpenChange={(next) => (next ? null : setApplyCandidate(null))}>
          <DialogContent title="应用参数到策略草稿">
            <div className="grid gap-3">
              <p className="text-sm text-muted">
                将把 {paramsInline(applyCandidate.candidate_params)} 写入策略代码的 <b className="text-ink">STRATEGY_PARAMS</b> 字典字面量。
                {taskDetail?.unused_params?.length ? (
                  <>
                    <br />
                    <span className="text-[var(--warn-ink)]">
                      警告：{taskDetail.unused_params.join('、')} 未被代码引用，应用后可能不生效。
                    </span>
                  </>
                ) : null}
                <br />
                注意：应用参数 ≠ 保存版本，确认后请回策略详情检查并保存。
              </p>
              <div className="flex justify-end gap-2">
                <Button onClick={() => setApplyCandidate(null)}>取消</Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={async () => {
                    if (!taskDetail) return
                    try {
                      setBusy(true)
                      await api.post(`/strategy-parameter-tunings/${taskDetail.id}/runs/${applyCandidate.run_id}/apply`, {})
                      toast('调优参数已写回策略草稿')
                      setApplyCandidate(null)
                      detail.reload()
                    } catch (err) {
                      toast.error((err as Error).message)
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  应用到草稿
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}

function paramsInline(params: Record<string, unknown>): string {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' · ')
}

function paramsLabel(candidate: TuningCandidate): string {
  const entries = Object.entries(candidate.candidate_params ?? {})
  if (!entries.length) return candidate.run_id.slice(0, 10)
  return entries.map(([key, value]) => `${key}=${String(value)}`).join(' · ')
}

function CreateTuningDialog({
  strategyId,
  strategyName,
  sourceParams,
  onClose,
  onCreated,
}: {
  strategyId: string
  strategyName: string
  sourceParams: Record<string, unknown>
  onClose: () => void
  onCreated: (tuningId: string) => void
}) {
  const keys = Object.keys(sourceParams).length
    ? Object.keys(sourceParams)
    : ['fast', 'slow']
  const [objective, setObjective] = React.useState('sharpe')
  const [values, setValues] = React.useState<Record<string, string>>(
    Object.fromEntries(keys.map((key) => [key, Array.isArray(sourceParams[key]) ? (sourceParams[key] as unknown[]).join(', ') : String(sourceParams[key] ?? '')])),
  )
  const [busy, setBusy] = React.useState(false)

  const parsed = React.useMemo(() => {
    const space: Record<string, unknown[]> = {}
    for (const key of keys) {
      const list = (values[key] ?? '')
        .split(/[,，\s]+/)
        .map((v) => v.trim())
        .filter(Boolean)
      const numeric = list.every((v) => /^-?\d+(\.\d+)?$/.test(v))
      space[key] = numeric ? list.map(Number) : list
    }
    return space
  }, [values, keys])

  const count = Object.values(parsed).reduce((product, list) => product * Math.max(list.length, 1), 1)
  const invalid = Object.values(parsed).some((list) => list.length < 1) || count < 1 || count > 63

  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent title="配置参数调优">
        <form
          className="grid gap-3"
          onSubmit={async (e) => {
            e.preventDefault()
            if (invalid) {
              toast.error('请为每个参数填写至少一个候选值，且候选组合须为 1–63 组')
              return
            }
            try {
              setBusy(true)
              const res = await api.post<{ tuning_id: string }>(
                `/strategy/${strategyId}/parameter-tunings`,
                { objective, param_space: parsed, max_candidates: count },
                { idempotencyKey: `tune-${strategyId}-${Date.now()}` },
              )
              toast('调优任务已创建')
              onCreated(res.tuning_id)
            } catch (err) {
              toast.error((err as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          <p className="text-sm text-muted">
            对「{strategyName}」使用当前代码与默认回测区间。为 STRATEGY_PARAMS 中的参数填写候选值（逗号分隔）。
          </p>
          <Field label="优化目标">
            <Select className="w-auto" value={objective} onChange={(e) => setObjective(e.target.value)}>
              {OBJECTIVES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            {keys.map((key) => (
              <Field label={`${key} 候选值`}>
                <Input
                  value={values[key] ?? ''}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                  placeholder="如 5, 10, 20"
                />
              </Field>
            ))}
          </div>
          <p className="text-sm text-muted tnum">
            将运行 <b className="text-ink">{count}</b> 组候选（另保留当前参数作基准）
            {invalid ? <span className="text-negative"> · 候选组合须为 1–63 组</span> : null}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={busy || invalid}>
              确认调优
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
