import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, FileSpreadsheet, Loader2, Pencil, Play, RotateCcw, Square, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api, downloadFile } from '@/lib/api'
import type {
  FuturesFunds, MinuteBar, Page, SimOrder, SimPerformance,
  SimPosition, SimTrade, SimulationAccountDetail, StockFunds, VersionedStrategy,
} from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { MarketBadge } from '@/components/MarketBadge'
import { StatusBadge } from '@/components/StatusBadge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, Td, Th, Tr } from '@/components/ui/table'
import { ConfirmDialog, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { MetricCard } from '@/components/MetricCard'
import { Chart, chartColors } from '@/components/Chart'
import { toast } from '@/components/ui/toast'
import { fmtDateTime, fmtInt, fmtMoney, fmtNum, fmtPctPlain, trendClass } from '@/lib/format'

const TRADE_PREFIX = (id: string) => `/pandaApi/poc/trade/simulation-accounts/${id}`

export default function SimulationDetailPage() {
  const { id } = useParams<{ id: string }>()
  const [detail, setDetail] = useState<SimulationAccountDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [funds, setFunds] = useState<StockFunds | FuturesFunds | null>(null)
  const [curves, setCurves] = useState<MinuteBar[] | null>(null)
  const [positions, setPositions] = useState<SimPosition[] | null>(null)
  const [orders, setOrders] = useState<SimOrder[] | null>(null)
  const [trades, setTrades] = useState<SimTrade[] | null>(null)
  const [logs, setLogs] = useState<string | null>(null)
  const [source, setSource] = useState<string | null>(null)
  const [performance, setPerformance] = useState<SimPerformance | null>(null)
  const [perfRange, setPerfRange] = useState<'today' | 'month' | 'year' | 'all'>('all')
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (!id) return
    setDetail(null)
    setError(null)
    api
      .get<SimulationAccountDetail>(`/simulation-accounts/${id}`)
      .then(setDetail)
      .catch(setError)
  }, [id, reloadKey])

  const isFutures = detail?.market === 'futures'
  const running = detail?.trading_status === 'running' || detail?.trading_status === 'starting' || detail?.trading_status === 'stopping'

  // 交易数据轮询（运行中 4s，停止 30s）
  useEffect(() => {
    if (!id || !detail) return
    const loadTradeData = async () => {
      try {
        const [f, c, p] = await Promise.all([
          api.get<StockFunds | FuturesFunds>(`${TRADE_PREFIX(id)}/funds`),
          api.get<{ bars: MinuteBar[] }>(`${TRADE_PREFIX(id)}/curves/minute`).catch(() => null),
          api.get<{ items: SimPosition[] }>(`${TRADE_PREFIX(id)}/positions`).catch(() => null),
        ])
        setFunds(f)
        if (c) setCurves(c.bars)
        if (p) setPositions(p.items)
      } catch {
        /* 交易侧不可用时显示 unknown */
      }
    }
    void loadTradeData()
    const interval = running ? 4000 : 30000
    pollingRef.current = setInterval(() => void loadTradeData(), interval)
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current)
    }
  }, [id, detail, running])

  // 状态变化后刷新研究侧
  useEffect(() => {
    if (!id) return
    const t = setInterval(() => {
      api
        .get<SimulationAccountDetail>(`/simulation-accounts/${id}`)
        .then((d) => setDetail((cur) => (cur?.trading_status !== d.trading_status ? d : cur)))
        .catch(() => undefined)
    }, 5000)
    return () => clearInterval(t)
  }, [id])

  const loadTabData = useCallback(
    async (tab: string) => {
      if (!id) return
      if (tab === 'orders' && orders == null) {
        api.get<{ items: SimOrder[] }>(`${TRADE_PREFIX(id)}/orders`, { skip: 0, count: 100 }).then((r) => setOrders(r.items)).catch(() => setOrders([]))
      }
      if (tab === 'trades' && trades == null) {
        api.get<{ items: SimTrade[] }>(`${TRADE_PREFIX(id)}/trades`, { skip: 0, count: 100 }).then((r) => setTrades(r.items)).catch(() => setTrades([]))
      }
      if (tab === 'logs' && logs == null) {
        api
          .get<unknown>(`${TRADE_PREFIX(id)}/logs`, { count: 200 })
          .then((r) => setLogs(typeof r === 'string' ? r : JSON.stringify(r, null, 2)))
          .catch(() => setLogs(''))
      }
      if (tab === 'source' && source == null) {
        api
          .get<unknown>(`${TRADE_PREFIX(id)}/source`)
          .then((r) => setSource(typeof r === 'string' ? r : String((r as { code?: string })?.code ?? '')))
          .catch(() => setSource(''))
      }
      if (tab === 'performance' && performance == null) {
        api.get<SimPerformance>(`${TRADE_PREFIX(id)}/performance`, { range: perfRange }).then(setPerformance).catch(() => setPerformance(null))
      }
    },
    [id, orders, trades, logs, source, performance, perfRange],
  )

  useEffect(() => {
    setPerformance(null)
    if (id) api.get<SimPerformance>(`${TRADE_PREFIX(id)}/performance`, { range: perfRange }).then(setPerformance).catch(() => setPerformance(null))
  }, [perfRange, id])

  const control = async (action: 'start' | 'stop' | 'restart') => {
    if (!id) return
    setBusy(action)
    try {
      const res = await api.post<{ status: string; requested: boolean }>(`/simulation-accounts/${id}/${action}`)
      toast.success(
        action === 'start' ? '启动请求已受理，模拟时钟开始推进' : action === 'stop' ? '停止请求已受理；持仓保留，不会自动平仓' : '重启请求已受理',
      )
      setDetail((d) => (d ? { ...d, trading_status: res.status as SimulationAccountDetail['trading_status'] } : d))
      setTimeout(() => setReloadKey((k) => k + 1), 1500)
    } catch (e) {
      toast.error((e as Error).message, true)
    } finally {
      setBusy(null)
    }
  }

  // normalize backend performance shapes (drawdown may be {series:[{ts,drawdown}]},
  // monthly may be {month:'YYYY-MM', return}) into the chart-friendly form
  const perfEq = Array.isArray(performance?.equity_curve)
    ? performance.equity_curve.map((p: any) => ({ ts: String(p.ts), value: Number(p.value ?? p.equity ?? p.return) }))
    : []
  const perfDd = (Array.isArray(performance?.drawdown)
    ? performance.drawdown
    : ((performance?.drawdown as any)?.series ?? []))
    .map((p: any) => ({ ts: String(p.ts), value: Number(p.value ?? p.drawdown ?? 0) }))
  const perfMonthly = (Array.isArray(performance?.monthly_returns) ? performance.monthly_returns : [])
    .map((m: any) => {
      if (m && typeof m.year === 'number') return m as { year: number; month: number; value: number | null }
      const [y, mo] = String(m.month ?? '').split('-')
      return { year: Number(y), month: Number(mo), value: m.value ?? m.return ?? null }
    })
  const perfAttrib = (Array.isArray(performance?.symbol_attribution) ? performance.symbol_attribution : [])
    .map((a: any) => ({ symbol: a.symbol, pnl: a.pnl ?? a.contribution ?? 0, fee: a.fee ?? 0 }))

  const equityOption = useMemo(() => {
    if (!curves?.length) return null
    return {
      grid: { left: 8, right: 12, top: 18, bottom: 24, containLabel: true },
      tooltip: { trigger: 'axis' as const },
      xAxis: {
        type: 'category' as const,
        data: curves.map((b) => b.ts.slice(11, 16)),
        boundaryGap: false,
        axisLabel: { color: chartColors.text, fontSize: 10 },
      },
      yAxis: { type: 'value' as const, scale: true, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
      series: [
        {
          name: '权益',
          type: 'line' as const,
          showSymbol: false,
          data: curves.map((b) => b.equity),
          lineStyle: { width: 1.6, color: chartColors.accent },
          itemStyle: { color: chartColors.accent },
          areaStyle: { opacity: 0.07 },
        },
      ],
    }
  }, [curves])

  if (error && !detail) {
    return (
      <div className="h-full overflow-y-auto p-6">
        <ErrorPane error={error} onRetry={() => setReloadKey((k) => k + 1)} />
      </div>
    )
  }
  if (!detail) return <LoadingPane className="h-full" />

  const stockF = !isFutures && funds ? (funds as StockFunds) : null
  const futF = isFutures && funds ? (funds as FuturesFunds) : null

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="flex items-center justify-between">
        <Link to="/simulation" className="inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
          <ArrowLeft size={14} /> 返回仿真盘
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {detail.trading_status === 'running' ? (
            <Button variant="danger" size="sm" disabled={!!busy} onClick={() => void control('stop')}>
              {busy === 'stop' ? <Loader2 className="animate-spin" /> : <Square size={13} />} 停止
            </Button>
          ) : (
            <Button variant="default" size="sm" disabled={!!busy || detail.trading_status === 'starting' || detail.trading_status === 'stopping'} onClick={() => void control('start')}>
              {busy === 'start' ? <Loader2 className="animate-spin" /> : <Play size={13} />} 启动
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void control('restart')}>
            {busy === 'restart' ? <Loader2 className="animate-spin" /> : <RotateCcw size={13} />} 重启
          </Button>
          <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
            <Pencil size={13} /> 编辑
          </Button>
          <Button variant="ghost" size="sm" className="text-down" onClick={() => setDeleteOpen(true)}>
            <Trash2 size={13} /> 删除
          </Button>
        </div>
      </div>

      <div className="mt-3">
        <PageHeader
          title={
            <span className="flex items-center gap-2.5">
              {detail.name}
              <MarketBadge market={detail.market} />
              <StatusBadge status={detail.trading_status} />
            </span>
          }
          description={
            <>
              策略 {detail.strategy_name} · v{detail.version_number} · 初始资金 {fmtMoney(detail.init_cash)} · 创建于 {fmtDateTime(detail.created_at)}
              {detail.error_message && <span className="ml-2 text-down">错误：{detail.error_message}</span>}
            </>
          }
        />
      </div>

      {/* 账户摘要 */}
      {funds ? (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
          {stockF && (
            <>
              <MetricCard label="动态权益" value={fmtMoney(stockF.marketValue + stockF.availableFunds + stockF.frozenCapital)} />
              <MetricCard label="单位净值" value={fmtNum(stockF.netValue, 4)} />
              <MetricCard label="累计收益" value={fmtMoney(stockF.totalProfit)} tone={stockF.totalProfit >= 0 ? 'up' : 'down'} />
              <MetricCard label="可用资金" value={fmtMoney(stockF.availableFunds)} />
              <MetricCard label="市值" value={fmtMoney(stockF.marketValue)} />
              <MetricCard label="冻结资金" value={fmtMoney(stockF.frozenCapital)} />
              <MetricCard label="累计手续费" value={fmtMoney(stockF.totalCommission)} />
              <MetricCard label="T+1 可卖市值" value={fmtMoney(stockF.t1SellableMarketValue)} />
            </>
          )}
          {futF && (
            <>
              <MetricCard label="动态权益" value={fmtMoney(futF.availableFunds + futF.margin + futF.holdingPnl)} />
              <MetricCard label="可用资金" value={fmtMoney(futF.availableFunds)} />
              <MetricCard label="保证金占用" value={fmtMoney(futF.margin)} />
              <MetricCard label="保证金占用率" value={fmtPctPlain(futF.marginRatio)} />
              <MetricCard label="杠杆倍数" value={fmtNum(futF.contractLeverage)} />
              <MetricCard label="净敞口率" value={fmtPctPlain(futF.netExposureRatio)} />
              <MetricCard label="多头市值" value={fmtMoney(futF.longMarketValue)} tone="up" />
              <MetricCard label="空头市值" value={fmtMoney(futF.shortMarketValue)} tone="down" />
              <MetricCard label="持仓盈亏" value={fmtMoney(futF.holdingPnl)} tone={futF.holdingPnl >= 0 ? 'up' : 'down'} />
            </>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-line bg-surface-2 px-4 py-3 text-[13px] text-muted">
          交易侧数据暂不可用（状态 {detail.trading_status}），启动后可查看资金与持仓。
        </div>
      )}

      {/* 分钟权益曲线 */}
      <section className="mt-4 rounded-2xl border border-line bg-surface p-4">
        <div className="mb-1.5 flex items-center justify-between">
          <h3 className="text-[13px] font-semibold text-ink">分钟权益曲线</h3>
          <Button
            variant="outline"
            size="xs"
            onClick={() =>
              void downloadFile(`${TRADE_PREFIX(id!)}/daily-report.xlsx`, `sim-${detail.name}-日报.xlsx`).catch((e) =>
                toast.error(e.message),
              )
            }
          >
            <FileSpreadsheet size={13} /> 日报 xlsx
          </Button>
        </div>
        {equityOption ? <Chart option={equityOption} height={220} /> : <EmptyPane title="暂无分钟权益数据" hint="账户启动并推进模拟时钟后生成" />}
      </section>

      {/* 主 tabs */}
      <Tabs defaultValue="data" className="mt-4" onValueChange={(v) => void loadTabData(v)}>
        <TabsList>
          <TabsTrigger value="data">交易数据</TabsTrigger>
          <TabsTrigger value="performance">绩效分析</TabsTrigger>
        </TabsList>

        <TabsContent value="data">
          <Tabs defaultValue="positions">
            <TabsList>
              <TabsTrigger value="positions">持仓</TabsTrigger>
              <TabsTrigger value="orders">委托</TabsTrigger>
              <TabsTrigger value="trades">成交</TabsTrigger>
              <TabsTrigger value="logs">日志</TabsTrigger>
              <TabsTrigger value="source">策略源码</TabsTrigger>
            </TabsList>

            <TabsContent value="positions">
              {positions == null ? (
                <LoadingPane />
              ) : positions.length === 0 ? (
                <EmptyPane title="暂无持仓" />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>{isFutures ? '合约' : '证券'}</Th>
                      {isFutures && <Th>方向</Th>}
                      <Th>总持仓</Th>
                      <Th>可卖/可平</Th>
                      <Th>今仓</Th>
                      <Th>冻结</Th>
                      <Th>成本价</Th>
                      <Th>最新价</Th>
                      <Th>市值</Th>
                      <Th>浮动盈亏</Th>
                      {isFutures && <Th>保证金</Th>}
                    </tr>
                  </thead>
                  <tbody>
                    {(positions ?? []).map((p, i) => (
                      <Tr key={i}>
                        <Td className="font-medium">{p.symbol}</Td>
                        {isFutures && (
                          <Td>
                            <span className={p.direction === 'long' ? 'text-up' : 'text-down'}>{p.direction === 'long' ? '多' : '空'}</span>
                          </Td>
                        )}
                        <Td className="tnum">{fmtInt(p.volume)}</Td>
                        <Td className="tnum">{fmtInt(p.sellable)}</Td>
                        <Td className="tnum">{fmtInt(p.tdPosition)}</Td>
                        <Td className="tnum">{fmtInt(p.frozenPosition)}</Td>
                        <Td className="tnum">{fmtNum(p.costPrice)}</Td>
                        <Td className="tnum">{fmtNum(p.lastPrice)}</Td>
                        <Td className="tnum">{fmtMoney(p.marketValue)}</Td>
                        <Td className={cn('tnum font-medium', trendClass(p.floatPnl))}>{fmtMoney(p.floatPnl)}</Td>
                        {isFutures && <Td className="tnum">{fmtMoney(p.margin)}</Td>}
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </TabsContent>

            <TabsContent value="orders">
              {orders == null ? (
                <LoadingPane />
              ) : orders.length === 0 ? (
                <EmptyPane title="暂无委托记录" />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>订单号</Th>
                      <Th>{isFutures ? '合约' : '证券'}</Th>
                      <Th>方向</Th>
                      {isFutures && <Th>开平</Th>}
                      <Th>价格</Th>
                      <Th>委托量</Th>
                      <Th>已成交</Th>
                      <Th>状态</Th>
                      <Th>时间</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {(orders ?? []).map((o) => (
                      <Tr key={o.id}>
                        <Td className="tnum text-xs text-muted">{o.id}</Td>
                        <Td className="font-medium">{o.symbol}</Td>
                        <Td>
                          <span className={o.side.toLowerCase().includes('buy') ? 'text-up' : 'text-down'}>{o.side}</span>
                        </Td>
                        {isFutures && <Td className="text-muted">{o.offset}</Td>}
                        <Td className="tnum">{fmtNum(o.price)}</Td>
                        <Td className="tnum">{fmtInt(o.ordered_qty)}</Td>
                        <Td className="tnum">{fmtInt(o.filled_qty)}</Td>
                        <Td>
                          <Badge variant="outline">{o.status}</Badge>
                        </Td>
                        <Td className="tnum whitespace-nowrap text-xs text-muted">{fmtDateTime(o.ts)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </TabsContent>

            <TabsContent value="trades">
              {trades == null ? (
                <LoadingPane />
              ) : trades.length === 0 ? (
                <EmptyPane title="暂无成交记录" />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>成交号</Th>
                      <Th>订单号</Th>
                      <Th>{isFutures ? '合约' : '证券'}</Th>
                      <Th>方向</Th>
                      {isFutures && <Th>开平</Th>}
                      <Th>成交价</Th>
                      <Th>数量</Th>
                      <Th>金额</Th>
                      <Th>手续费</Th>
                      <Th>时间</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {(trades ?? []).map((t) => (
                      <Tr key={t.id}>
                        <Td className="tnum text-xs text-muted">{t.id}</Td>
                        <Td className="tnum text-xs text-muted">{t.order_id}</Td>
                        <Td className="font-medium">{t.symbol}</Td>
                        <Td>
                          <span className={t.side.toLowerCase().includes('buy') ? 'text-up' : 'text-down'}>{t.side}</span>
                        </Td>
                        {isFutures && <Td className="text-muted">{t.offset}</Td>}
                        <Td className="tnum">{fmtNum(t.price)}</Td>
                        <Td className="tnum">{fmtInt(t.qty)}</Td>
                        <Td className="tnum">{fmtMoney(t.amount)}</Td>
                        <Td className="tnum text-muted">{fmtNum(t.fee)}</Td>
                        <Td className="tnum whitespace-nowrap text-xs text-muted">{fmtDateTime(t.ts)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </TabsContent>

            <TabsContent value="logs">
              {logs == null ? (
                <LoadingPane />
              ) : !logs ? (
                <EmptyPane title="暂无日志" />
              ) : (
                <pre className="max-h-96 overflow-auto rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-muted">{logs}</pre>
              )}
            </TabsContent>

            <TabsContent value="source">
              {source == null ? (
                <LoadingPane />
              ) : (
                <pre className="max-h-[32rem] overflow-auto rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-ink">{source || '# 暂无源码'}</pre>
              )}
            </TabsContent>
          </Tabs>
        </TabsContent>

        <TabsContent value="performance">
          <div className="mb-3 flex items-center gap-2">
            <span className="text-[13px] text-muted">区间</span>
            <div className="flex rounded-lg bg-surface-3/60 p-0.5">
              {([
                ['today', '今日'],
                ['month', '本月'],
                ['year', '今年'],
                ['all', '成立以来'],
              ] as const).map(([v, label]) => (
                <button
                  key={v}
                  onClick={() => setPerfRange(v)}
                  className={cn('rounded-md px-2.5 py-1 text-xs font-medium', perfRange === v ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink')}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-xs text-muted/70">夏普等长期指标采用成立以来口径</span>
          </div>
          {performance == null ? (
            <EmptyPane title="暂无绩效数据" hint="账户运行并产生交易后可查看；日收益依赖交易日结算刷新" />
          ) : (
            <div className="grid gap-4">
              {performance.insufficient_reason && (
                <p className="rounded-lg bg-warn-bg px-3 py-2 text-xs text-warn">{performance.insufficient_reason}</p>
              )}
              <section className="rounded-2xl border border-line bg-surface p-4">
                <h3 className="mb-1.5 text-[13px] font-semibold text-ink">净值与回撤</h3>
                {perfEq.length > 0 ? (
                <Chart
                  height={260}
                  option={{
                    grid: [
                      { left: 8, right: 12, top: 24, bottom: '46%', containLabel: true },
                      { left: 8, right: 12, top: '60%', bottom: 8, containLabel: true },
                    ],
                    tooltip: { trigger: 'axis' as const },
                    axisPointer: { link: [{ xAxisIndex: 'all' as never }] },
                    xAxis: [
                      { type: 'category' as const, gridIndex: 0, data: perfEq.map((p: { ts: string }) => p.ts.slice(0, 10)), axisLabel: { show: false }, boundaryGap: false },
                      { type: 'category' as const, gridIndex: 1, data: perfDd.map((p: { ts: string }) => p.ts.slice(0, 10)), axisLabel: { color: chartColors.text, fontSize: 10 }, boundaryGap: false },
                    ],
                    yAxis: [
                      { type: 'value' as const, gridIndex: 0, scale: true, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
                      { type: 'value' as const, gridIndex: 1, axisLabel: { color: chartColors.text, fontSize: 10, formatter: (v: number) => `${(v * 100).toFixed(0)}%` }, splitLine: { lineStyle: { color: chartColors.line } } },
                    ],
                    series: [
                      { name: '净值', type: 'line' as const, xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, data: perfEq.map((p: { value: number }) => p.value), lineStyle: { width: 1.6, color: chartColors.accent }, itemStyle: { color: chartColors.accent } },
                      { name: '回撤', type: 'line' as const, xAxisIndex: 1, yAxisIndex: 1, showSymbol: false, areaStyle: { opacity: 0.15 }, data: perfDd.map((p: { value: number }) => p.value), lineStyle: { width: 1.2, color: chartColors.down }, itemStyle: { color: chartColors.down } },
                    ],
                  }}
                />
                ) : (
                  <EmptyPane title="暂无净值数据" hint="账户启动并生成日度结算后展示" />
                )}
              </section>
              <div className="grid gap-4 lg:grid-cols-2">
                <MetricTable title="风险调整收益" data={performance.risk_adjusted} pct />
                <MetricTable title="交易质量" data={performance.trade_quality} pct />
                <MetricTable title="执行质量" data={performance.execution_quality} pct />
                {perfAttrib.length > 0 && (
                  <section className="rounded-2xl border border-line bg-surface p-4">
                    <h3 className="mb-2 text-[13px] font-semibold text-ink">{isFutures ? '品种归因' : '标的归因'}</h3>
                    <Table>
                      <thead>
                        <tr>
                          <Th>标的</Th>
                          <Th>盈亏</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {perfAttrib.map((s, i) => (
                          <Tr key={i}>
                            <Td className="font-medium">{s.symbol}</Td>
                            <Td className={cn('tnum', trendClass(s.pnl))}>{fmtMoney(s.pnl)}</Td>
                          </Tr>
                        ))}
                      </tbody>
                    </Table>
                  </section>
                )}
              </div>
              {/* 月度热力 */}
              {perfMonthly.length > 0 && (
                <section className="rounded-2xl border border-line bg-surface p-4">
                  <h3 className="mb-2 text-[13px] font-semibold text-ink">月度收益热力</h3>
                  <MonthlyHeat monthly={perfMonthly} />
                </section>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* 编辑账户 */}
      <EditSimDialog open={editOpen} onOpenChange={setEditOpen} detail={detail} onSaved={() => setReloadKey((k) => k + 1)} />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="删除仿真账户"
        description={
          <>
            将删除账户「{detail.name}」及其委托、成交与绩效记录，此操作不可撤销。删除前请先停止账户。
          </>
        }
        requireText={detail.name}
        confirmText="删除账户"
        danger
        onConfirm={async () => {
          try {
            await api.del(`/simulation-accounts/${detail.id}`, { confirm_name: detail.name })
            toast.success('账户已删除')
            window.history.back()
          } catch (e) {
            toast.error((e as Error).message)
          }
        }}
      />
    </div>
  )
}

function MetricTable({ title, data, pct }: { title: string; data: Record<string, number | null> | undefined; pct?: boolean }) {
  const entries = Object.entries(data ?? {})
  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <h3 className="mb-2 text-[13px] font-semibold text-ink">{title}</h3>
      {entries.length === 0 ? (
        <p className="text-xs text-muted">数据不足，暂不可得</p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
          {entries.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2 border-b border-line py-1 text-[13px] last:border-b-0">
              <dt className="text-muted">{k}</dt>
              <dd className={cn('tnum font-medium', typeof v === 'number' ? trendClass(v) : 'text-muted')}>
                {v == null ? '—' : pct && Math.abs(v) < 10 ? fmtPctPlain(v) : fmtNum(v)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

function MonthlyHeat({ monthly }: { monthly: { year: number; month: number; value: number | null }[] }) {
  const years = [...new Set(monthly.map((m) => m.year))].sort()
  const cell = (v: number | null) => {
    if (v == null) return <span className="text-muted/40">—</span>
    const intensity = Math.min(1, Math.abs(v) / 0.12)
    const bg = v >= 0 ? `rgba(30, 122, 85, ${0.12 + intensity * 0.55})` : `rgba(191, 58, 76, ${0.12 + intensity * 0.55})`
    return (
      <span className="tnum" style={{ background: bg }} title={`${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}%`}>
        {v >= 0 ? '+' : ''}
        {(v * 100).toFixed(1)}%
      </span>
    )
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[42rem] border-collapse text-center text-xs tnum">
        <thead>
          <tr>
            <th className="p-1.5 text-left text-muted">年份</th>
            {Array.from({ length: 12 }, (_, i) => (
              <th key={i} className="p-1.5 font-medium text-muted">
                {i + 1}月
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {years.map((y) => (
            <tr key={y}>
              <td className="p-1.5 text-left font-medium text-ink">{y}</td>
              {Array.from({ length: 12 }, (_, i) => {
                const m = monthly.find((x) => x.year === y && x.month === i + 1)
                return (
                  <td key={i} className="p-0.5">
                    <span className="block rounded-md px-1 py-1.5">{cell(m?.value ?? null)}</span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function EditSimDialog({
  open,
  onOpenChange,
  detail,
  onSaved,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  detail: SimulationAccountDetail
  onSaved: () => void
}) {
  const [name, setName] = useState(detail.name)
  const [versionId, setVersionId] = useState(detail.version_id)
  const [versions, setVersions] = useState<{ id: string; version_number: number; name: string }[]>([])
  const [saving, setSaving] = useState(false)
  const stopped = detail.trading_status === 'stopped' || detail.trading_status === 'unknown'

  useEffect(() => {
    if (open) {
      setName(detail.name)
      setVersionId(detail.version_id)
      api
        .get<Page<VersionedStrategy>>(`/strategy/versioned-page`, { offset: 0, limit: 100 })
        .then((p) => {
          const s = p.items.find((x) => x.id === detail.strategy_id)
          if (s) setVersions(s.versions)
          else setVersions([])
        })
        .catch(() => setVersions([]))
    }
  }, [open, detail])

  const save = async () => {
    setSaving(true)
    try {
      await api.patch(`/simulation-accounts/${detail.id}`, {
        name: name.trim() || undefined,
        version_id: versionId !== detail.version_id ? versionId : undefined,
      })
      toast.success('账户已更新；切换版本后需重新启动')
      onOpenChange(false)
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(26rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>编辑仿真账户</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          <Field label="账户名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="策略版本" hint={stopped ? '可切换同一策略的其他已保存版本，切换后需重新启动' : '仅停止状态下可切换版本'}>
            <Select value={versionId} onChange={(e) => setVersionId(e.target.value)} disabled={!stopped || versions.length === 0}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version_number} · {v.name}
                </option>
              ))}
              {versions.length === 0 && <option value={detail.version_id}>v{detail.version_number}（当前）</option>}
            </Select>
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button variant="default" disabled={saving} onClick={() => void save()}>
            {saving && <Loader2 className="animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
