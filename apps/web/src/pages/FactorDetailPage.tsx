import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { apiRequest, subscribeSSE } from '@/lib/api'
import { cn, fmtPct, signColor } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { DatePicker } from '@/components/ui/DatePicker'
import { Badge, Button, Card, EmptyState, Input, MarketBadge, Progress, StatusBadge, Textarea } from '@/components/ui/primitives'
import { Dialog, DialogContent, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/overlays'
import { BarSeriesChart, HistogramChart, MultiLineChart } from '@/components/charts/Charts'
import type { FactorDetail, FactorRunDetail, ValidationResult } from '@/types/api'

export function FactorDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { pushToast, setActiveConvId, fetchConversations, fetchGlobalStatus } = useAppStore()

  const [fac, setFac] = useState<FactorDetail | null>(null)
  const [codeType, setCodeType] = useState<'formula' | 'python'>('formula')
  const [code, setCode] = useState('')
  const [params, setParams] = useState<Record<string, any>>({
    period_start: '2023-01-01',
    period_end: '2024-12-31',
    adjustment_cycle: 5,
    group_number: 5,
    factor_direction: 1,
    stock_pool: '全市场',
  })
  const [dirty, setDirty] = useState(false)
  const [validation, setValidation] = useState<ValidationResult | null>(null)

  const [runDetail, setRunDetail] = useState<FactorRunDetail | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(0)

  const [f2sOpen, setF2sOpen] = useState(false)
  const [f2sName, setF2sName] = useState('')
  const [mobilePane, setMobilePane] = useState<'editor' | 'results'>('editor')

  const load = useCallback(async () => {
    if (!id) return
    try {
      const [f, rPage] = await Promise.all([
        apiRequest<FactorDetail>(`/factor/${id}`),
        apiRequest<{ items: { id: string }[] }>(`/factor/runs/${id}?limit=10`).catch(() => ({ items: [] })),
      ])
      setFac(f)
      setCodeType(f.code_type || 'formula')
      setCode(f.code || '')
      setParams((p) => ({ ...p, ...(f.parameters || {}) }))
      setF2sName(`${f.name}选股策略`)
      setDirty(false)
      if (rPage.items?.[0]?.id) {
        const rd = await apiRequest<FactorRunDetail>(`/factor-runs/${rPage.items[0].id}`).catch(() => null)
        setRunDetail(rd)
      }
    } catch (err: any) {
      pushToast({ title: '加载因子失败', description: err.message, variant: 'error' })
    }
  }, [id, pushToast])

  useEffect(() => {
    load()
  }, [load])

  const handleSave = async () => {
    if (!fac) return
    try {
      const updated = await apiRequest<Partial<FactorDetail>>(`/factor/${fac.id}`, {
        method: 'PATCH',
        body: { code_type: codeType, code, parameters: params, revision: fac.revision },
      })
      setFac((prev) => (prev ? { ...prev, ...updated, code_type: codeType, code, parameters: params } : prev))
      setDirty(false)
      pushToast({ title: '因子定义已保存', variant: 'success' })
    } catch (err: any) {
      pushToast({ title: '保存失败', description: err.message, variant: 'error' })
    }
  }

  const handleValidate = async () => {
    if (!fac) return
    try {
      const res = await apiRequest<ValidationResult>('/factor/validate-code', {
        method: 'POST',
        body: { code, code_type: codeType, market: fac.market, scope: 'full' },
      })
      setValidation(res)
      pushToast({ title: res.ok ? '因子校验通过' : '因子校验未通过', description: res.errors[0]?.message, variant: res.ok ? 'success' : 'error' })
    } catch (err: any) {
      pushToast({ title: '校验失败', description: err.message, variant: 'error' })
    }
  }

  const handleRun = async () => {
    if (!fac) return
    if (dirty) await handleSave()
    try {
      const res = await apiRequest<{ run_id: string }>(`/factor/run-analysis/${fac.id}`, {
        method: 'POST',
        idempotencyKey: `fac-${fac.id}-${Date.now()}`,
        body: params,
      })
      setRunning(true)
      setMobilePane('results')
      setProgress(12)
      const unsub = subscribeSSE(
        `/factor-runs/${res.run_id}/stream`,
        (_ev, data) => {
          if (data?.percent !== undefined) setProgress(data.percent)
          if (data?.status === 'succeeded' || data?.status === 'failed' || data?.percent >= 100) {
            setRunning(false)
            unsub()
            load()
            fetchGlobalStatus()
          }
        },
        () => {
          setRunning(false)
          load()
        }
      )
    } catch (err: any) {
      pushToast({ title: '发起分析失败', description: err.message, variant: 'error' })
    }
  }

  const handleToStrategy = async () => {
    if (!fac) return
    try {
      const res = await apiRequest<{ conversation_id: string }>(`/factor/${fac.id}/to-strategy`, {
        method: 'POST',
        body: { strategy_name: f2sName.trim() || `${fac.name}策略`, top_n: 20, rebalance_days: params.adjustment_cycle || 5 },
      })
      setF2sOpen(false)
      await fetchConversations()
      setActiveConvId(res.conversation_id)
      pushToast({ title: '已发起因子转策略', description: '生成校验后请单独运行回测', variant: 'success' })
      navigate('/')
    } catch (err: any) {
      pushToast({ title: '转换失败', description: err.message, variant: 'error' })
    }
  }

  const handleAiOptimize = async () => {
    if (!fac) return
    try {
      const res = await apiRequest<{ conversation_id: string }>(`/factor/${fac.id}/ai-optimize`, { method: 'POST' })
      await fetchConversations()
      setActiveConvId(res.conversation_id)
      pushToast({ title: '已启动 AI 因子优化', description: '正在工作台生成因子改进方案', variant: 'success' })
      navigate('/')
    } catch (err: any) {
      pushToast({ title: '发起 AI 优化失败', description: err.message, variant: 'error' })
    }
  }

  if (!fac) return <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">正在加载因子实验室...</div>

  const fd = runDetail?.factor_data
  const colors = ['#0D7A51', '#1E7F74', '#8D6A2F', '#C06338', '#C63F30']
  const multiSeries = [
    ...(runDetail?.group_return || []).map((g, idx) => ({
      name: `G${g.group}`,
      color: colors[idx % colors.length],
      data: g.cumulative,
    })),
    ...(runDetail?.return_chart?.long_short?.length
      ? [{ name: '多空组合 (L-S)', color: '#2A47C8', dashed: true, data: runDetail.return_chart.long_short }]
      : []),
  ]

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 border-b border-border bg-card px-3.5 py-2.5 sm:px-6 sm:py-3 shrink-0">
        <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap min-w-0">
          <Button variant="ghost" size="sm" onClick={() => navigate('/factors')}>
            <Icon name="arrowLeft" size={14} /> <span className="hidden sm:inline">因子库</span>
          </Button>
          <span className="text-muted-foreground hidden sm:inline">/</span>
          <span className="text-sm sm:text-base font-semibold truncate max-w-[180px] sm:max-w-none">{fac.name}</span>
          <MarketBadge market={fac.market} />
          <Badge variant="neutral" className="font-mono">{codeType === 'python' ? 'Python Factor' : '公式'}</Badge>
          {runDetail && <StatusBadge status={runDetail.status} />}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap w-full sm:w-auto justify-end">
          <Button variant="secondary" size="sm" onClick={handleAiOptimize}>
            <Icon name="sparkles" size={13} /> AI 优化
          </Button>
          <Button variant="soft" size="sm" onClick={() => setF2sOpen(true)}>
            <Icon name="layers" size={13} /> 因子转策略
          </Button>
          <Button variant="secondary" size="sm" disabled={!dirty} onClick={handleSave}>
            <Icon name="save" size={13} /> 保存
          </Button>
          <Button size="sm" disabled={running} onClick={handleRun}>
            <Icon name="play" size={13} /> {running ? `分析中 ${progress}%` : '运行因子分析'}
          </Button>
        </div>
      </header>

      {/* Mobile / Narrow-Tablet Pane Switcher (< 1024px) */}
      <div className="lg:hidden flex items-center gap-1 border-b border-border bg-card-subtle px-3.5 py-2 shrink-0">
        <div className="inline-flex w-full rounded-lg bg-muted p-0.5 border border-border">
          <button
            type="button"
            onClick={() => setMobilePane('editor')}
            className={cn(
              'flex-1 h-7.5 px-3 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer',
              mobilePane === 'editor' ? 'bg-card text-foreground shadow-2xs font-semibold' : 'text-muted-foreground'
            )}
          >
            <Icon name="code" size={13} />
            <span>参数与定义</span>
            {dirty && <span className="h-1.5 w-1.5 rounded-full bg-warn" />}
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('results')}
            className={cn(
              'flex-1 h-7.5 px-3 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer',
              mobilePane === 'results' ? 'bg-card text-foreground shadow-2xs font-semibold' : 'text-muted-foreground'
            )}
          >
            <Icon name="barChart" size={13} />
            <span>分析结果</span>
            {running ? (
              <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-mono text-primary">
                {progress}%
              </span>
            ) : runDetail?.status ? (
              <span className={cn('h-1.5 w-1.5 rounded-full', runDetail.status === 'succeeded' ? 'bg-ok' : 'bg-warn')} />
            ) : null}
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden flex-col lg:flex-row">
        {/* LEFT */}
        <section
          className={cn(
            'w-full lg:w-[42%] lg:border-r border-border overflow-y-auto p-3.5 sm:p-5 flex-col gap-4 bg-background flex-1 lg:flex-none',
            mobilePane === 'editor' ? 'flex' : 'hidden lg:flex'
          )}
        >
          <Card className="p-4 flex flex-col gap-3">
            <h3 className="text-[13px] font-semibold">分析参数设置</h3>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">样本开始</label>
                <DatePicker
                  value={params.period_start}
                  maxDate={params.period_end || undefined}
                  onChange={(v) => { setParams({ ...params, period_start: v }); setDirty(true) }}
                  className="h-7.5"
                />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">样本结束</label>
                <DatePicker
                  value={params.period_end}
                  minDate={params.period_start || undefined}
                  onChange={(v) => { setParams({ ...params, period_end: v }); setDirty(true) }}
                  className="h-7.5"
                />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">调仓周期 (日)</label>
                <Input type="number" value={params.adjustment_cycle} onChange={(e) => { setParams({ ...params, adjustment_cycle: Number(e.target.value) }); setDirty(true) }} className="h-7.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">分组数量</label>
                <Input type="number" value={params.group_number} onChange={(e) => { setParams({ ...params, group_number: Number(e.target.value) }); setDirty(true) }} className="h-7.5 font-mono text-xs" />
              </div>
            </div>
          </Card>

          <Card className="p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[13px] font-semibold">因子定义</h3>
              <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border">
                {(['formula', 'python'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => { setCodeType(m); setDirty(true) }}
                    className={cn('h-6 px-2.5 rounded-md text-[11px] font-medium cursor-pointer', codeType === m ? 'bg-card shadow-2xs' : 'text-muted-foreground')}
                  >
                    {m === 'formula' ? '公式模式' : 'Python 模式'}
                  </button>
                ))}
              </div>
            </div>
            <div className="rounded-lg border border-primary/20 bg-accent px-3 py-2 text-[11.5px] text-accent-foreground">
              切换公式/Python 模式会保留当前编辑文本而不自动转换；Python 模式须定义一个继承 <code className="font-mono">Factor</code> 的类。
            </div>
            <Textarea
              value={code}
              onChange={(e) => { setCode(e.target.value); setDirty(true) }}
              rows={codeType === 'formula' ? 4 : 9}
              className="font-mono text-xs bg-[var(--code-bg)] resize-none"
            />
            {validation && (
              <div className={cn('text-xs', validation.ok ? 'text-ok' : 'text-err')}>
                {validation.ok ? '✓ 语法校验通过' : validation.errors[0]?.message}
              </div>
            )}
            <div className="flex justify-end">
              <Button variant="secondary" size="xs" onClick={handleValidate}>立即校验</Button>
            </div>
          </Card>
        </section>

        {/* RIGHT */}
        <section
          className={cn(
            'flex-1 min-w-0 overflow-y-auto p-3.5 sm:p-5 flex-col gap-4 bg-card-subtle',
            mobilePane === 'results' ? 'flex' : 'hidden lg:flex'
          )}
        >
          {dirty && runDetail && (
            <div className="rounded-xl border border-warn/35 bg-warn-soft px-3.5 py-2 text-xs text-warn flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Icon name="alertTriangle" size={14} className="shrink-0" />
                <span>
                  <strong>草稿未保存</strong>：以下结果来自历史运行快照（{runDetail.id.slice(0, 12)}），不代表当前因子草稿。
                </span>
              </div>
              <Button variant="secondary" size="xs" onClick={handleSave} className="shrink-0">
                立即保存
              </Button>
            </div>
          )}

          {running && (
            <Card className="p-3.5 flex flex-col gap-1.5">
              <div className="flex justify-between text-xs text-primary font-medium">
                <span>正在执行因子 IC 与分层回测计算...</span>
                <span className="font-mono">{progress}%</span>
              </div>
              <Progress value={progress} />
            </Card>
          )}

          {!fd ? (
            <Card>
              <EmptyState icon={<Icon name="barChart" size={20} />} title="尚无因子分析结果" description="点击右上角「运行因子分析」计算 IC、Rank IC、衰减与分层收益。" />
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {[
                  { l: 'IC 均值', v: fd.ic_mean != null ? `${fd.ic_mean >= 0 ? '+' : ''}${fd.ic_mean.toFixed(4)}` : '—', c: 'text-foreground' },
                  { l: 'Rank IC', v: fd.rank_ic_mean != null ? `${fd.rank_ic_mean >= 0 ? '+' : ''}${fd.rank_ic_mean.toFixed(4)}` : '—', c: 'text-foreground' },
                  { l: 'ICIR', v: fd.icir != null ? fd.icir.toFixed(2) : '—', c: 'text-foreground' },
                  { l: '单调性得分', v: fd.monotonicity != null ? `${(fd.monotonicity * 100).toFixed(1)}%` : '—', c: '' },
                  { l: '多空年化收益', v: fmtPct(fd.long_short_annual, 2, true), c: signColor(fd.long_short_annual) },
                  { l: '多空夏普', v: fd.long_short_sharpe != null ? fd.long_short_sharpe.toFixed(2) : '—', c: '' },
                ].map((k) => (
                  <Card key={k.l} className="px-3.5 py-2.5 flex flex-col gap-0.5">
                    <span className="text-[11px] text-muted-foreground">{k.l}</span>
                    <span className={cn('font-mono tabular-nums text-[17px] font-semibold', k.c)}>{k.v}</span>
                  </Card>
                ))}
              </div>

              <Tabs defaultValue="quantiles" className="flex flex-col gap-4">
                <TabsList className="bg-card px-3 rounded-xl border border-border">
                  <TabsTrigger value="quantiles">分组累计收益</TabsTrigger>
                  <TabsTrigger value="ic">IC 时序与衰减</TabsTrigger>
                  <TabsTrigger value="latest">最新标的因子值</TabsTrigger>
                </TabsList>

                <TabsContent value="quantiles" className="mt-0">
                  <Card className="p-4">
                    <h4 className="text-[13px] font-semibold mb-2">分层累计收益与多空组合</h4>
                    <MultiLineChart seriesList={multiSeries} height={250} />
                  </Card>
                </TabsContent>

                <TabsContent value="ic" className="mt-0 grid grid-cols-1 md:grid-cols-2 gap-4">
                  <Card className="p-4">
                    <h4 className="text-[13px] font-semibold mb-2">IC 时间序列</h4>
                    <BarSeriesChart
                      items={(runDetail?.ic_charts?.series || []).slice(-30).map((x) => ({ label: String(x.ts).slice(5, 10), value: Number((x.ic * 100).toFixed(2)) }))}
                      suffix="%"
                      height={180}
                    />
                  </Card>
                  <Card className="p-4">
                    <h4 className="text-[13px] font-semibold mb-2">滞后期 IC 衰减</h4>
                    <BarSeriesChart
                      items={(runDetail?.ic_charts?.decay || []).map((x) => ({ label: `Lag ${x.lag}`, value: Number((x.ic * 100).toFixed(2)) }))}
                      suffix="%"
                      height={180}
                    />
                  </Card>
                  <Card className="p-4 md:col-span-2">
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="text-[13px] font-semibold">IC 分布直方图</h4>
                      <span className="text-[11px] text-muted-foreground font-mono">
                        样本数 {(runDetail?.ic_charts?.series || []).length}
                      </span>
                    </div>
                    <HistogramChart
                      values={(runDetail?.ic_charts?.series || []).map((x) => Number(x.ic || 0))}
                      height={175}
                    />
                  </Card>
                </TabsContent>

                <TabsContent value="latest" className="mt-0">
                  <Card className="overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                            <th className="text-left px-4 py-2.5 w-14">排名</th>
                            <th className="text-left px-3 py-2.5">标的</th>
                            <th className="text-left px-3 py-2.5 hidden sm:table-cell">因子值分布</th>
                            <th className="text-right px-4 py-2.5">最新因子值</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border font-mono tabular-nums whitespace-nowrap">
                          {(() => {
                            const list = runDetail?.last_date_top_factor || []
                            const maxAbs = Math.max(0.0001, ...list.map((x) => Math.abs(x.value)))
                            return list.map((r, i) => (
                              <tr key={i} className="hover:bg-card-subtle">
                                <td className="px-4 py-2.5 text-muted-foreground">#{i + 1}</td>
                                <td className="px-3 py-2.5 font-sans">
                                  <span className="font-medium">{r.name || r.symbol}</span>{' '}
                                  <span className="font-mono text-[11px] text-muted-foreground">{r.symbol}</span>
                                </td>
                                <td className="px-3 py-2.5 w-44 hidden sm:table-cell">
                                  <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                                    <div
                                      className={cn('h-full rounded-full', r.value >= 0 ? 'bg-pos' : 'bg-neg')}
                                      style={{ width: `${Math.min(100, (Math.abs(r.value) / maxAbs) * 100)}%` }}
                                    />
                                  </div>
                                </td>
                                <td className={cn('px-4 py-2.5 text-right font-semibold', signColor(r.value))}>
                                  {r.value >= 0 ? '+' : ''}
                                  {r.value.toFixed(4)}
                                </td>
                              </tr>
                            ))
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                </TabsContent>
              </Tabs>
            </>
          )}
        </section>
      </div>

      <Dialog open={f2sOpen} onOpenChange={setF2sOpen}>
        <DialogContent title={`因子转策略 · ${fac.name}`} size="sm">
          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              将在新对话中基于当前因子生成并校验策略草稿；入库后不会自动运行回测，请核对逻辑后单独运行。
            </p>
            <Input value={f2sName} onChange={(e) => setF2sName(e.target.value)} placeholder="目标策略名称" />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setF2sOpen(false)}>取消</Button>
              <Button size="sm" onClick={handleToStrategy}>提交生成策略</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
