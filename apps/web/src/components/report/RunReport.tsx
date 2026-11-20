/*
 * RunReport —— 运行报告组件（回测 + 因子分析），对齐 prototype/sol-6.2/report.js + report.css。
 *
 * 数据接口：
 *   GET /strategy-runs/{run_id}（回测详情）、GET /factor-runs/{run_id}（因子分析详情），
 *   自动探测运行类型；运行中每 4s 轮询刷新。
 * 导出：交易 CSV（后端 trades.csv）/ 净值 CSV（前端）/ 日志 TXT（前端）/ PDF（后端 report.pdf）。
 */
import * as React from 'react'
import { useNavigate } from 'react-router-dom'
import * as echarts from 'echarts'
import { api, downloadFile, downloadText } from '@/lib/api'
import { formatAmount, formatPercent } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/table'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from '@/components/ui/dropdown'
import { Empty } from '@/components/ui/empty'
import { Icon } from '@/lib/icons'
import { Input, Select } from '@/components/ui/input'
import { SkeletonRows } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toast'
import { useAppStore } from '@/store/app'
import type {
  BacktestRunDetail,
  EquityPoint,
  FactorRunDetail,
  LogRecord,
  KlineResponse,
  SymbolPerformance,
  TradeRecord,
} from '@/types/api'
import {
  BACKTEST_STEPS,
  CANDLE_DOWN,
  CANDLE_UP,
  FACTOR_STEPS,
  MARK_BUY,
  MARK_SELL,
  PALETTE,
  Pager,
  RunStatusBadge,
  STAGE_LABEL,
  Chart,
  cssVar,
  dataSourceLabel,
  isRunActive,
  useInterval,
  usePagedList,
  ymdCompact,
  ymdDot,
} from '@/pages/research/shared'

export interface RunReportProps {
  runId: string
  title?: string
  onClose?: () => void
  className?: string
}

const RANGES: Array<{ key: '1Y' | '3Y' | '全部'; months: number }> = [
  { key: '1Y', months: 12 },
  { key: '3Y', months: 36 },
  { key: '全部', months: 0 },
]

const SIDE_LABEL: Record<string, string> = { buy: '买入', sell: '卖出' }
const OFFSET_LABEL: Record<string, string> = { open: '开仓', close: '平仓' }

function pct(value: number | null | undefined, digits = 1): string {
  return value == null || Number.isNaN(value) ? '—' : formatPercent(value, digits)
}

function num(value: number | null | undefined, digits = 2): string {
  return value == null || Number.isNaN(value) ? '—' : value.toFixed(digits)
}

// ---------- 指标卡（原型 .report-metrics：dt 小字 + dd 大数字，三列分隔线） ----------

function MetricStrip({ items }: { items: Array<[string, React.ReactNode, React.ReactNode?]> }) {
  return (
    <div className="grid grid-cols-3 gap-x-3 gap-y-4 border-b border-line py-4">
      {items.map(([label, value, detail], index) => (
        <div
          key={`${label}-${index}`}
          className={
            'grid min-w-0 justify-items-start gap-1 ' + (index % 3 === 0 ? 'px-0' : 'border-l border-line px-[clamp(6px,2cqw,17px)]')
          }
        >
          <span className="text-[0.82rem] text-muted">{label}</span>
          <strong className="tnum text-[clamp(1.05rem,2.2vw,1.8rem)] font-[640] tracking-[-0.045em] break-all">{value}</strong>
          {detail ? <small className="text-[0.76rem] text-muted">{detail}</small> : null}
        </div>
      ))}
    </div>
  )
}

function Section({
  title,
  head,
  children,
}: {
  title?: React.ReactNode
  head?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="my-4 min-w-0">
      {title || head ? (
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[1.05rem] font-[650]">{title}</h3>
          {head}
        </div>
      ) : null}
      {children}
    </section>
  )
}

function TabButtons({
  tabs,
  value,
  onChange,
  small,
  ariaLabel,
}: {
  tabs: Array<[string, string]>
  value: string
  onChange: (value: string) => void
  small?: boolean
  ariaLabel?: string
}) {
  return (
    <div role="group" aria-label={ariaLabel} className={small ? 'inline-flex rounded-lg border border-line bg-soft p-0.5' : 'inline-flex flex-wrap gap-[5px]'}>
      {tabs.map(([key, label]) => {
        const active = key === value
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(key)}
            className={
              small
                ? `cursor-pointer rounded-[7px] px-2 py-1 text-[0.79rem] font-semibold ${active ? 'bg-tint text-accent-strong' : 'text-muted hover:bg-paper'}`
                : `cursor-pointer rounded-[7px] px-[15px] py-1.5 font-semibold ${active ? 'bg-tint text-accent-strong' : 'text-muted hover:bg-soft'}`
            }
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

// ---------- 累计收益曲线（策略紫实线渐变 + 基准虚线 + 交易点空心圆 + 十字线 tooltip） ----------

function windowPoints(equity: EquityPoint[], months: number): EquityPoint[] {
  const list = Array.isArray(equity) ? equity : []
  if (!months || list.length < 2) return list
  const lastTs = new Date(list[list.length - 1].ts).getTime()
  const cutoff = lastTs - months * 365.25 * 86400000 / 12
  const filtered = list.filter((p) => new Date(p.ts).getTime() >= cutoff)
  return filtered.length >= 2 ? filtered : list.slice(-2)
}

function normalizedSeries(points: EquityPoint[], pick: (p: EquityPoint) => number | null | undefined): Array<number | null> {
  const raw = points.map((p) => pick(p))
  let base: number | null = null
  for (const value of raw) {
    if (value != null) {
      base = value
      break
    }
  }
  if (base == null || base === 0) return raw.map(() => null)
  return raw.map((value) => (value == null ? null : value / base - 1))
}

function nearestTradeCount(trades: TradeRecord[], points: EquityPoint[], index: number): number {
  if (!trades.length || !points.length) return 0
  const ts = points[index]?.ts
  if (!ts) return 0
  const target = new Date(ts).getTime()
  // 附近 = 时间轴上 ±5 个采样点（约一周交易日）
  const from = new Date(points[Math.max(0, index - 5)]?.ts ?? ts).getTime() - 1
  const to = new Date(points[Math.min(points.length - 1, index + 5)]?.ts ?? ts).getTime() + 1
  return trades.filter((t) => {
    const time = new Date(t.ts).getTime()
    return time >= from && time <= to && time <= target + 4 * 86400000 && time >= target - 8 * 86400000
  }).length
}

function EquityChart({ points, trades, height = 280 }: { points: EquityPoint[]; trades: TradeRecord[]; height?: number }) {
  const option = React.useMemo<echarts.EChartsOption>(() => {
    const accent = cssVar('--accent', '#6348ca')
    const muted = cssVar('--muted', '#646778')
    const line = cssVar('--line', '#e6e6ef')
    const strategy = normalizedSeries(points, (p) => p.equity)
    const hasBenchmark = points.some((p) => p.benchmark != null)
    const benchmark = normalizedSeries(points, (p) => p.benchmark)
    const dates = points.map((p) => p.ts.slice(0, 10))
    const tsIndex = new Map(points.map((p, i) => [p.ts.slice(0, 10), i]))
    const markers: Array<[number, number]> = []
    for (const trade of trades) {
      const index = tsIndex.get(trade.ts.slice(0, 10))
      if (index != null && strategy[index] != null) markers.push([index, strategy[index] as number])
    }
    const series: echarts.SeriesOption[] = [
      {
        name: '策略',
        type: 'line',
        data: strategy,
        showSymbol: false,
        connectNulls: true,
        lineStyle: { width: 1.9, color: accent },
        itemStyle: { color: accent },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(115, 86, 217, 0.18)' },
            { offset: 1, color: 'rgba(115, 86, 217, 0.015)' },
          ]),
        },
        z: 3,
      },
      {
        name: '交易',
        type: 'scatter',
        data: markers,
        symbol: 'circle',
        symbolSize: 7,
        itemStyle: { color: 'transparent', borderColor: accent, borderWidth: 1.6 },
        tooltip: { show: false },
        silent: true,
        z: 4,
      },
    ]
    if (hasBenchmark) {
      series.splice(1, 0, {
        name: '基准',
        type: 'line',
        data: benchmark,
        showSymbol: false,
        connectNulls: true,
        lineStyle: { width: 1.4, color: PALETTE[1], type: 'dashed' },
        itemStyle: { color: PALETTE[1] },
        z: 2,
      })
    }
    return {
      grid: { left: 50, right: 14, top: 12, bottom: 33 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', label: { backgroundColor: muted } },
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params]
          const first = list[0] as { dataIndex: number }
          const index = first?.dataIndex ?? 0
          const date = dates[index] ?? ''
          const equity = points[index]?.equity
          const rows = list
            .filter((p) => (p as { seriesName?: string }).seriesName !== '交易')
            .map((p) => {
              const item = p as { seriesName?: string; value?: number | null; color?: string }
              const value = item.value
              if (value == null) return ''
              return `<span>${item.seriesName ?? ''}<b>${pct(value, 2)}</b></span>`
            })
            .join('')
          const equityRow = equity != null ? `<span>策略权益<b>¥${formatAmount(equity, 0, false)}</b></span>` : ''
          const near = nearestTradeCount(trades, points, index)
          const tradeRow = `<span>附近交易<b>${near} 笔</b></span>`
          return `<div class="report-tip"><strong>${date}</strong>${rows}${equityRow}${tradeRow}</div>`
        },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: line } },
        axisTick: { show: false },
        axisLabel: { color: muted, fontSize: 11, formatter: (v: string) => v.slice(0, 7) },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: muted, fontSize: 11, formatter: (v: number) => `${v > 0 ? '' : ''}${(v * 100).toFixed(0)}%` },
        splitLine: { lineStyle: { color: line, type: [2, 4].join(',') as never, dashOffset: 2, opacity: 0.9 } },
        axisLine: { show: false },
      },
      series,
    }
  }, [points, trades])

  return <Chart option={option} height={height} ariaLabel="累计收益曲线：移动指针查看该时间点数据" />
}

// ---------- 基准统计（客户端从 equity 序列计算，原型 stats()） ----------

function seriesStats(values: Array<number | null>): { total: number | null; annual: number | null; drawdown: number | null; sharpe: number | null } {
  const clean = values.filter((v): v is number => v != null)
  if (clean.length < 2) return { total: null, annual: null, drawdown: null, sharpe: null }
  let peak = clean[0]
  let drawdown = 0
  const returns: number[] = []
  for (let i = 1; i < clean.length; i += 1) {
    peak = Math.max(peak, clean[i])
    drawdown = Math.min(drawdown, clean[i] / peak - 1)
    if (clean[i - 1] !== 0) returns.push(clean[i] / clean[i - 1] - 1)
  }
  const total = clean[clean.length - 1] / clean[0] - 1
  const years = Math.max(clean.length / 244, 1 / 244)
  const annual = total > -1 ? (1 + total) ** (1 / years) - 1 : -1
  const mean = returns.reduce((s, v) => s + v, 0) / (returns.length || 1)
  const deviation = Math.sqrt(returns.reduce((s, v) => s + (v - mean) ** 2, 0) / (returns.length || 1))
  const sharpe = deviation ? (mean / deviation) * Math.sqrt(returns.length / years) : 0
  return { total, annual, drawdown, sharpe }
}

// ---------- 持仓标的 dialog：日 K 蜡烛图 + 交易标记 + 交易时间线 ----------

function SymbolDialog({
  run,
  symbol,
  perf,
  trades,
}: {
  run: BacktestRunDetail
  symbol: string
  perf: SymbolPerformance
  trades: TradeRecord[]
  onClose?: () => void
}) {
  const endDate = ymdCompact(run.equity?.[(run.equity?.length ?? 1) - 1]?.ts ?? run.params?.backtest?.period_end)
  const [klines, setKlines] = React.useState<KlineResponse | null>(null)
  const [klineError, setKlineError] = React.useState<unknown>(null)
  const [loading, setLoading] = React.useState(true)

  React.useEffect(() => {
    let alive = true
    setLoading(true)
    setKlineError(null)
    api
      .get<KlineResponse>('/market/klines', {
        market: run.market,
        symbol,
        period: '1d',
        limit: 120,
        end_date: endDate,
      })
      .then((data) => alive && setKlines(data))
      .catch((err) => alive && setKlineError(err))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [run.market, symbol, endDate])

  const bars = React.useMemo(
    () => (klines?.bars ?? []).slice().sort((a, b) => a.ts.localeCompare(b.ts)),
    [klines],
  )

  const candleOption = React.useMemo<echarts.EChartsOption>(() => {
    if (!bars.length) return {}
    const muted = cssVar('--muted', '#646778')
    const line = cssVar('--line', '#e6e6ef')
    const tsSet = new Map(bars.map((b, i) => [b.ts.slice(0, 10), i]))
    const buyMarks: Array<[number, number]> = []
    const sellMarks: Array<[number, number]> = []
    for (const trade of trades) {
      const index = tsSet.get(trade.ts.slice(0, 10))
      if (index == null) continue
      const bar = bars[index]
      if (trade.side === 'buy') buyMarks.push([index, bar.l * 0.985])
      else sellMarks.push([index, bar.h * 1.015])
    }
    const series: echarts.SeriesOption[] = [
      {
        name: '日K',
        type: 'candlestick',
        data: bars.map((b) => [b.o, b.c, b.l, b.h]),
        itemStyle: { color: CANDLE_UP, color0: CANDLE_DOWN, borderColor: CANDLE_UP, borderColor0: CANDLE_DOWN },
      },
    ]
    if (buyMarks.length) {
      series.push({
        name: '买入',
        type: 'scatter',
        data: buyMarks,
        symbol: 'triangle',
        symbolSize: 9,
        itemStyle: { color: MARK_BUY },
      })
    }
    if (sellMarks.length) {
      series.push({
        name: '卖出',
        type: 'scatter',
        data: sellMarks,
        symbol: 'triangle',
        symbolSize: 9,
        symbolRotate: 180,
        itemStyle: { color: MARK_SELL },
      })
    }
    return {
      grid: { left: 56, right: 14, top: 14, bottom: 30 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
      },
      xAxis: {
        type: 'category',
        data: bars.map((b) => b.ts.slice(0, 10)),
        axisLine: { lineStyle: { color: line } },
        axisLabel: { color: muted, fontSize: 11 },
      },
      yAxis: { scale: true, splitLine: { lineStyle: { color: line } }, axisLabel: { color: muted, fontSize: 11 } },
      series,
    }
  }, [bars, trades])

  return (
    <DialogContent title={`${symbol} · 走势与交易`} className="w-[min(760px,calc(100%-24px))]">
      <div className="grid gap-3">
        <MetricStrip
          items={[
            ['净盈亏', formatAmount(perf.net_pnl, 0)],
            ['已实现盈亏', formatAmount(perf.realized_pnl, 0)],
            ['手续费', formatAmount(perf.fee, 2)],
          ]}
        />
        <Section title="区间价格走势与交易标记">
          {loading ? (
            <SkeletonRows rows={4} />
          ) : klineError || !bars.length ? (
            <Empty
              title="行情数据暂不可用"
              description={(klineError as Error)?.message ?? '该标的近期日线加载失败，仍可在下方查看交易记录。'}
            />
          ) : (
            <>
              <Chart option={candleOption} height={300} ariaLabel={`${symbol} 日K与交易标记`} />
              <p className="my-2 text-[0.85rem] text-muted">红色 ▲ 标记为买入，绿色 ▼ 标记为卖出。</p>
            </>
          )}
        </Section>
        <Section title={`交易时间线 · ${trades.length} 笔`}>
          <DataTable
            headers={['交易时间', '方向', '开平', '价格', '数量', '手续费', '备注']}
            rows={trades.map((trade) => [
              trade.ts,
              <span className={trade.side === 'buy' ? 'font-[650] text-negative' : 'font-[650] text-positive'}>
                {SIDE_LABEL[trade.side] ?? trade.side}
              </span>,
              OFFSET_LABEL[trade.offset ?? ''] ?? trade.offset ?? '—',
              num(trade.price),
              num(trade.qty, 0),
              num(trade.fee),
              trade.reason ?? '—',
            ])}
            empty="该标的在本次运行中没有交易"
          />
        </Section>
      </div>
    </DialogContent>
  )
}

// ---------- 主组件 ----------

export default function RunReport({ runId: propRunId, title, onClose, className }: RunReportProps) {
  const navigate = useNavigate()
  const setActiveConversation = useAppStore((s) => s.setActiveConversation)
  const bumpConversations = useAppStore((s) => s.bumpConversations)

  const [runId, setRunId] = React.useState(propRunId)
  React.useEffect(() => {
    setRunId(propRunId)
    kindRef.current = null
  }, [propRunId])

  const kindRef = React.useRef<'backtest' | 'factor' | null>(null)
  const [kind, setKind] = React.useState<'backtest' | 'factor' | null>(null)
  const [run, setRun] = React.useState<BacktestRunDetail | FactorRunDetail | null>(null)
  const [error, setError] = React.useState<unknown>(null)
  const [loading, setLoading] = React.useState(true)
  const [tab, setTab] = React.useState('overview')
  const [range, setRange] = React.useState<'1Y' | '3Y' | '全部'>('全部')
  const [fullOpen, setFullOpen] = React.useState(false)
  const [symbolDialog, setSymbolDialog] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const load = React.useCallback(async () => {
    setLoading(true)
    try {
      if (kindRef.current === 'factor') {
        const detail = await api.get<FactorRunDetail>(`/factor-runs/${runId}`)
        setRun(detail)
      } else {
        try {
          const detail = await api.get<BacktestRunDetail>(`/strategy-runs/${runId}`)
          kindRef.current = 'backtest'
          setKind('backtest')
          setRun(detail)
        } catch (err) {
          if (kindRef.current === 'backtest') throw err
          const detail = await api.get<FactorRunDetail>(`/factor-runs/${runId}`)
          kindRef.current = 'factor'
          setKind('factor')
          setRun(detail)
        }
      }
      setError(null)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [runId])

  React.useEffect(() => {
    void load()
  }, [load])

  const active = isRunActive(run?.status)
  useInterval(() => void load(), active, 4000)

  const isFactor = kind === 'factor'
  const reportName = isFactor ? '因子分析' : '回测报告'
  const backtest = !isFactor ? (run as BacktestRunDetail | null) : null
  const factor = isFactor ? (run as FactorRunDetail | null) : null
  const bt = backtest?.params?.backtest ?? backtest?.parameters?.backtest ?? null
  const metrics = run?.metrics ?? null

  // ----- 导出 -----
  const exportEquityCsv = React.useCallback(() => {
    if (!backtest) return
    const rows = [['日期', '策略权益', '基准', '收益率%']]
    for (const p of backtest.equity ?? []) {
      rows.push([p.ts, String(p.equity), p.benchmark != null ? String(p.benchmark) : '', String(p.return_pct ?? '')])
    }
    const text = '\uFEFF' + rows.map((r) => r.map((v) => `"${v.replaceAll('"', '""')}"`).join(',')).join('\r\n')
    downloadText(`${title ?? backtest.id}-净值曲线.csv`, text)
    toast('已导出净值 CSV')
  }, [backtest, title])

  const exportLogTxt = React.useCallback(() => {
    if (!run) return
    const lines = (run.log ?? []).map((l) => `${(l.ts ?? '').slice(0, 10)} [${(l.level ?? 'info').toUpperCase()}] ${l.message}`)
    downloadText(`${run.id}-运行日志.txt`, lines.join('\n') || '（无日志）', 'text/plain;charset=utf-8')
    toast('已下载全部运行日志')
  }, [run])

  const exportFactorCsv = React.useCallback(() => {
    if (!factor) return
    const rows: string[][] = [['统计项', '数值']]
    const fd = factor.factor_data ?? {}
    for (const key of Object.keys(fd)) {
      if (key === 'display') continue
      rows.push([key, String(fd[key as keyof typeof fd] ?? '')])
    }
    rows.push([], ['分组', '累计收益率'])
    for (const group of factor.group_return ?? []) {
      const last = group.cumulative?.[(group.cumulative?.length ?? 1) - 1]?.value
      rows.push([group.label ?? `第${group.group}组`, String(last ?? '')])
    }
    const text = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\r\n')
    downloadText(`${title ?? factor.id}-分析结果.csv`, text)
    toast('已导出分析结果 CSV')
  }, [factor, title])

  // ----- 动作 -----
  const cancelRun = React.useCallback(async () => {
    if (!run) return
    try {
      setBusy(true)
      await api.post(`/${isFactor ? 'factor-runs' : 'strategy-runs'}/${run.id}/cancel`)
      toast('已请求取消运行')
      await load()
    } catch (err) {
      toast.error((err as Error).message || '取消失败')
    } finally {
      setBusy(false)
    }
  }, [run, isFactor, load])

  const rerun = React.useCallback(async () => {
    if (!run) return
    try {
      setBusy(true)
      if (isFactor && run.factor_id) {
        const res = await api.post<{ run_id: string }>(
          `/factor/run-analysis/${run.factor_id}`,
          { ...(run.params?.analysis ?? {}) },
          { idempotencyKey: `re-${run.factor_id}-${Date.now()}` },
        )
        kindRef.current = 'factor'
        setRunId(res.run_id)
      } else if (run.strategy_id) {
        const res = await api.post<{ run_id: string }>(
          `/strategy/run-backtest/${run.strategy_id}`,
          { backtest: { ...(run.params?.backtest ?? {}) } },
          { idempotencyKey: `re-${run.strategy_id}-${Date.now()}` },
        )
        kindRef.current = 'backtest'
        setRunId(res.run_id)
      } else {
        toast.error('缺少关联资产，无法重跑')
        return
      }
      setRun(null)
      setTab('overview')
      toast('已发起新运行')
    } catch (err) {
      toast.error((err as Error).message || '重跑失败')
    } finally {
      setBusy(false)
    }
  }, [run, isFactor])

  const aiOptimizeFactor = React.useCallback(async () => {
    if (!factor?.factor_id) return
    try {
      setBusy(true)
      const res = await api.post<{ conversation_id?: string }>(`/factor/${factor.factor_id}/ai-optimize`, {})
      bumpConversations()
      if (res.conversation_id) {
        setActiveConversation(res.conversation_id)
        navigate('/')
      }
    } catch (err) {
      toast.error((err as Error).message || 'AI 优化发起失败')
    } finally {
      setBusy(false)
    }
  }, [factor, bumpConversations, setActiveConversation, navigate])

  // ----- 派生数据 -----
  const equity = backtest?.equity ?? []
  const trades = backtest?.trades ?? []
  const windowed = React.useMemo(
    () => windowPoints(equity, RANGES.find((r) => r.key === range)?.months ?? 0),
    [equity, range],
  )
  const hasBenchmark = equity.some((p) => p.benchmark != null)
  const benchStats = React.useMemo(
    () => seriesStats(hasBenchmark ? normalizedSeries(equity, (p) => p.benchmark) : []),
    [equity, hasBenchmark],
  )
  const strategySeries = React.useMemo(() => normalizedSeries(equity, (p) => p.equity), [equity])
  const strategyStats = React.useMemo(() => seriesStats(strategySeries), [strategySeries])

  const [direction, setDirection] = React.useState('')
  const tradesFiltered = React.useMemo(
    () => trades.filter((t) => !direction || t.side === direction),
    [trades, direction],
  )
  const tradeTable = usePagedList(tradesFiltered)
  const logTable = usePagedList(run?.log ?? [])
  const factorTop = usePagedList(factor?.last_date_top_factor ?? [])

  const symbolPerf = backtest?.symbol_performance ?? []
  const symbolTrades = React.useMemo(
    () => (symbolDialog ? trades.filter((t) => t.symbol === symbolDialog) : []),
    [trades, symbolDialog],
  )
  const symbolPerfRow = symbolPerf.find((row) => row.symbol === symbolDialog)

  // ---------- 渲染 ----------
  const headTitle = title ?? reportName

  if (loading && !run) {
    return (
      <div className={className ?? 'p-5'}>
        <div className="mb-3 flex items-center gap-2.5">
          <Icon name="chart" className="text-accent" />
          <strong className="text-[1.05rem]">{reportName}</strong>
        </div>
        <SkeletonRows rows={6} />
      </div>
    )
  }

  if (error && !run) {
    return (
      <div className={className ?? ''}>
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Icon name="chart" className="text-accent" />
            <strong className="text-[1.05rem]">{headTitle}</strong>
          </div>
          {onClose ? (
            <Button variant="ghost" size="iconSm" aria-label="关闭" onClick={onClose}>
              <Icon name="close" size={14} />
            </Button>
          ) : null}
        </div>
        <Empty title="暂无运行数据" description={`${(error as Error)?.message ?? String(error)}（运行可能已被删除）`} className="py-14">
          {onClose ? (
            <Button size="sm" onClick={onClose}>
              关闭
            </Button>
          ) : null}
        </Empty>
      </div>
    )
  }

  if (!run) return null

  const status = run.status
  const done = status === 'succeeded'
  const progressPercent = Math.min(100, Math.max(0, Number(run.progress?.percent ?? 0)))
  const steps = isFactor ? FACTOR_STEPS : BACKTEST_STEPS
  const activeStep = Math.min(steps.length - 1, Math.floor((progressPercent / 100) * steps.length))

  // 参数快照（后端字段名 → 展示文案）
  const snapshotRows: Array<[string, React.ReactNode]> = []
  if (isFactor) {
    const a = factor?.params?.analysis ?? {}
    snapshotRows.push(
      ['市场', run.market], 
      ['开始日期', ymdDot(String(a.period_start ?? ''))],
      ['结束日期', ymdDot(String(a.period_end ?? ''))],
      ['调仓周期（天）', String(a.adjustment_cycle ?? '—')],
      ['分组数', String(a.group_number ?? '—')],
      ['因子方向', Number(a.factor_direction) === -1 ? '反向' : '正向'],
      ['标的池', String(a.stock_pool ?? '—')],
      ['表达形式', factor?.code_type === 'python' ? 'Python' : '公式'],
    )
  } else if (bt) {
    const symbol = bt.standard_symbol ? String(bt.standard_symbol) : ''
    snapshotRows.push(
      ['市场', run.market],
      ['开始日期', ymdDot(String(bt.period_start ?? ''))],
      ['结束日期', ymdDot(String(bt.period_end ?? ''))],
      ['初始资金', bt.init_balance != null ? `¥${formatAmount(bt.init_balance, 0, false)}` : '—'],
      ['基准', symbol ? (INDEX_LABEL_TEXT[symbol] ?? symbol) : '无基准'],
      ['频率', FREQ_LABEL_TEXT[String(bt.frequency ?? '')] ?? bt.frequency ?? '—'],
      ['手续费倍率', bt.commission_rate != null ? `×${bt.commission_rate}` : '—'],
      ['滑点', bt.slippage != null ? num(bt.slippage) : '—'],
      ['保证金倍率', bt.margin_rate != null ? `×${bt.margin_rate}` : '—'],
    )
  }

  return (
    <div className={className ?? ''}>
      {/* 头部：报告图标 + 名称 + 状态 + 导出下拉 */}
      <header className="flex min-h-[60px] flex-wrap items-center justify-between gap-2 break-words border-b border-line px-[clamp(12px,3cqw,24px)] py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon name="chart" className="text-accent" />
          <strong className="text-[1.05rem]">{reportName}</strong>
          <RunStatusBadge status={status} />
        </div>
        <div className="flex items-center gap-2">
          {done ? (
            <button type="button" className="text-[0.86rem] font-semibold text-accent hover:underline" onClick={() => setFullOpen(true)}>
              参数快照
            </button>
          ) : null}
          {done ? (
            <Dropdown>
              <DropdownTrigger asChild>
                <Button size="sm">
                  <Icon name="download" size={13} /> 导出 <Icon name="down" size={13} />
                </Button>
              </DropdownTrigger>
              <DropdownContent align="end">
                {isFactor ? (
                  <DropdownItem onSelect={exportFactorCsv}>分析结果 CSV</DropdownItem>
                ) : (
                  <DropdownItem
                    onSelect={() => {
                      void downloadFile(`/strategy-runs/${run.id}/trades.csv`, `${run.id}-交易明细.csv`)
                      toast('已导出交易 CSV')
                    }}
                  >
                    交易明细 CSV
                  </DropdownItem>
                )}
                {!isFactor ? <DropdownItem onSelect={exportEquityCsv}>净值曲线 CSV</DropdownItem> : null}
                <DropdownItem onSelect={exportLogTxt}>运行日志 TXT</DropdownItem>
                {!isFactor ? (
                  <DropdownItem
                    onSelect={() => {
                      void downloadFile(`/strategy-runs/${run.id}/report.pdf`, `${run.id}-回测报告.pdf`)
                      toast('已导出报告 PDF')
                    }}
                  >
                    报告打印 / PDF
                  </DropdownItem>
                ) : null}
              </DropdownContent>
            </Dropdown>
          ) : null}
          {isFactor && factor?.factor_id ? (
            <Button size="sm" disabled={busy} onClick={aiOptimizeFactor}>
              <Icon name="spark" size={13} /> AI 优化
            </Button>
          ) : null}
          {onClose ? (
            <Button variant="ghost" size="iconSm" aria-label="关闭报告" onClick={onClose}>
              <Icon name="close" size={14} />
            </Button>
          ) : null}
        </div>
      </header>

      <div className="p-[clamp(13px,3cqw,24px)]">
        {/* 标题 + 区间 meta + 数据来源标注 */}
        <div className="mb-3.5">
          <h2 className="text-[clamp(1.35rem,3.4vw,1.9rem)] font-[670] tracking-[-0.025em] break-all">{headTitle}</h2>
          <p className="tnum mt-0.5 text-[0.88rem] text-muted">
            {ymdDot(String((isFactor ? factor?.params?.analysis?.period_start : bt?.period_start) ?? ''))} –{' '}
            {ymdDot(String((isFactor ? factor?.params?.analysis?.period_end : bt?.period_end) ?? ''))}
            <span className="ml-1.5 border-l border-line pl-2 leading-none">{dataSourceLabel(run.data_source)}</span>
            {run.data_version ? <span className="ml-1.5 border-l border-line pl-2 leading-none">{run.data_version}</span> : null}
            {factor?.sample ? (
              <span className="ml-1.5 border-l border-line pl-2 leading-none">
                {factor.sample.rebalance_count ?? '—'} 次调仓 · {factor.sample.symbols ?? '—'} 标的
              </span>
            ) : null}
          </p>
        </div>

        {done ? (
          <>
            {isFactor ? (
              <div className="mb-1 border-b border-line pb-2.5">
                <TabButtons
                  tabs={[
                    ['groups', '分组收益'],
                    ['ic', 'IC 分析'],
                    ['latest', '最新因子值'],
                  ]}
                  value={tab}
                  onChange={(v) => setTab(v)}
                  ariaLabel="因子报告视图"
                />
              </div>
            ) : (
              <div className="mb-1 border-b border-line pb-2.5">
                <TabButtons
                  tabs={[
                    ['overview', '概览'],
                    ['holdings', '持仓'],
                    ['trades', '交易'],
                    ['logs', '日志'],
                  ]}
                  value={tab}
                  onChange={(v) => setTab(v)}
                  ariaLabel="回测报告视图"
                />
              </div>
            )}
            <FactorOrBacktestBody
              tab={tab}
              setTab={setTab}
              isFactor={!!isFactor}
              run={run}
              backtest={backtest}
              factor={factor}
              range={range}
              setRange={setRange}
              windowed={windowed}
              equity={equity}
              trades={trades}
              metrics={metrics}
              strategyStats={strategyStats}
              benchStats={benchStats}
              hasBenchmark={hasBenchmark}
              bt={bt}
              snapshotRows={snapshotRows}
              tradeTable={tradeTable}
              direction={direction}
              setDirection={setDirection}
              logTable={logTable}
              factorTop={factorTop}
              onOpenFull={() => setFullOpen(true)}
              onOpenSymbol={setSymbolDialog}
              exportEquityCsv={exportEquityCsv}
              exportLogTxt={exportLogTxt}
            />
          </>
        ) : (
          <RunStateBody
            status={status}
            progressPercent={progressPercent}
            stage={run.progress?.stage}
            message={run.progress?.message}
            error={run.error}
            steps={steps}
            activeStep={activeStep}
            busy={busy}
            onCancel={cancelRun}
            onRerun={rerun}
          />
        )}
      </div>

      {/* 完整报告 dialog */}
      {fullOpen ? (
        <Dialog open onOpenChange={(next) => (next ? null : setFullOpen(false))}>
          <DialogContent title={reportName} className="w-[min(860px,calc(100%-24px))]">
            <FullReport
              run={run}
              isFactor={!!isFactor}
              equity={equity}
              trades={trades}
              metrics={metrics}
              strategyStats={strategyStats}
              snapshotRows={snapshotRows}
              onRerun={rerun}
              exportEquityCsv={exportEquityCsv}
              exportLogTxt={exportLogTxt}
            />
          </DialogContent>
        </Dialog>
      ) : null}

      {/* 标的详情 dialog */}
      {symbolDialog && backtest ? (
        <Dialog open onOpenChange={(next) => (next ? null : setSymbolDialog(null))}>
          <SymbolDialog
            run={backtest}
            symbol={symbolDialog}
            perf={
              symbolPerfRow ?? {
                symbol: symbolDialog,
                net_pnl: null,
                realized_pnl: null,
                fee: null,
              }
            }
            trades={symbolTrades}
            onClose={() => setSymbolDialog(null)}
          />
        </Dialog>
      ) : null}
    </div>
  )
}

const INDEX_LABEL_TEXT: Record<string, string> = {
  SH000001: '上证指数',
  SH000300: '沪深300',
  SH000905: '中证500',
  SH000852: '中证1000',
}
const FREQ_LABEL_TEXT: Record<string, string> = { '1d': '日线', '1w': '周线', '1M': '月线' }

// ---------- 运行中 / 失败 / 取消 ----------

function RunStateBody({
  status,
  progressPercent,
  stage,
  message,
  error,
  steps,
  activeStep,
  busy,
  onCancel,
  onRerun,
}: {
  status: string
  progressPercent: number
  stage?: string | null
  message?: string | null
  error?: string | null
  steps: string[]
  activeStep: number
  busy: boolean
  onCancel: () => void
  onRerun: () => void
}) {
  const activeRun = status === 'running' || status === 'queued' || status === 'cancelling'
  const heading = activeRun ? '运行进度' : status === 'cancelled' ? '运行已取消' : status === 'cancelling' ? '取消中' : '运行失败'
  const detail =
    status === 'failed'
      ? error || '请重新核对参数后运行。'
      : status === 'cancelled'
        ? '本次运行没有生成完整报告。'
        : message || '正在按运行参数快照执行，完成后自动展示报告。'
  return (
    <div className="mt-5 rounded-[11px] border border-line bg-soft p-4">
      <h3 className="text-[1.05rem] font-[650]">{heading}</h3>
      <p className="mt-1.5 mb-3 text-[0.88rem] text-muted">{detail}</p>
      {activeRun ? (
        <>
          <div className="flex justify-between gap-3 text-[0.86rem]">
            <span>{STAGE_LABEL[stage ?? ''] ?? stage ?? '处理中'}</span>
            <strong className="tnum">{progressPercent.toFixed(0)}%</strong>
          </div>
          <progress className="mt-1.5 h-2 w-full accent-[var(--accent)]" max={100} value={progressPercent} aria-label="运行进度" />
          <ol className="my-3 grid list-disc gap-2 pl-5 text-[0.91rem] text-muted">
            {steps.map((step, index) => (
              <li key={step} className={index < activeStep ? 'text-positive' : index === activeStep ? 'font-[650] text-accent-strong' : ''}>
                {step}
              </li>
            ))}
          </ol>
          <Button disabled={busy || status === 'cancelling'} onClick={onCancel}>
            取消运行
          </Button>
        </>
      ) : (
        <Button variant="primary" disabled={busy} onClick={onRerun}>
          重新配置运行
        </Button>
      )}
    </div>
  )
}

// ---------- 报告主体 ----------

interface BodyProps {
  tab: string
  setTab: (tab: string) => void
  isFactor: boolean
  run: BacktestRunDetail | FactorRunDetail
  backtest: BacktestRunDetail | null
  factor: FactorRunDetail | null
  range: '1Y' | '3Y' | '全部'
  setRange: (range: '1Y' | '3Y' | '全部') => void
  windowed: EquityPoint[]
  equity: EquityPoint[]
  trades: TradeRecord[]
  metrics: Record<string, number | null | undefined> | null
  strategyStats: { total: number | null; annual: number | null; drawdown: number | null; sharpe: number | null }
  benchStats: { total: number | null; annual: number | null; drawdown: number | null; sharpe: number | null }
  hasBenchmark: boolean
  bt: Record<string, unknown> | null
  snapshotRows: Array<[string, React.ReactNode]>
  tradeTable: ReturnType<typeof usePagedList<TradeRecord>>
  direction: string
  setDirection: (value: string) => void
  logTable: ReturnType<typeof usePagedList<LogRecord>>
  factorTop: ReturnType<typeof usePagedList<{ symbol: string; name?: string | null; value: number }>>
  onOpenFull: () => void
  onOpenSymbol: (symbol: string) => void
  exportEquityCsv: () => void
  exportLogTxt: () => void
}

function FactorOrBacktestBody(props: BodyProps) {
  const {
    tab,
    isFactor,
    factor,
    backtest,
    range,
    setRange,
    windowed,
    trades,
    metrics,
    strategyStats,
    benchStats,
    hasBenchmark,
    tradeTable,
    direction,
    setDirection,
    logTable,
    factorTop,
    onOpenFull,
    onOpenSymbol,
    exportEquityCsv,
    exportLogTxt,
  } = props

  if (isFactor && factor) {
    const fd = factor.factor_data ?? {}
    const groups = Array.isArray(factor.group_return) ? factor.group_return : []
    if (tab === 'ic') return <IcTab factor={factor} />
    if (tab === 'latest') {
      return (
        <Section title="期末因子值">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Input
              type="search"
 className="max-w-[220px]"
              value={factorTop.query}
              onChange={(e) => {
                factorTop.setQuery(e.target.value)
                factorTop.setPage(1)
              }}
              placeholder="搜索名称或代码"
              aria-label="搜索因子值"
            />
          </div>
          {factorTop.visible.length ? (
            <>
              <DataTable
                headers={['标的', '代码', '因子值', '排序']}
                rows={factorTop.visible.map((row, index) => [
                  row.name || '—',
                  row.symbol,
                  num(row.value, 4),
                  (factorTop.filtered.indexOf(row) + 1 + index * 0) || '—',
                ])}
              />
              <Pager page={factorTop.page} pages={factorTop.pages} total={factorTop.total} onPage={factorTop.setPage} />
            </>
          ) : (
            <div className="rounded-lg bg-soft p-6 text-center text-muted">没有符合筛选条件的记录</div>
          )}
        </Section>
      )
    }
    // 分组收益（默认 tab）
    const metricItems: Array<[string, React.ReactNode, React.ReactNode?]> = [
      ['IC 均值', num(fd.ic_mean, 4), `ICIR ${num(fd.icir, 2)}`],
      ['Rank IC 均值', num(fd.rank_ic_mean, 4), `正 IC 比例见 IC 分析`],
      ['多空年化', pct(fd.long_short_annual), `夏普 ${num(fd.long_short_sharpe, 2)}`],
    ]
    return (
      <>
        <MetricStrip items={metricItems} />
        <GroupChartSection groups={groups} />
        <LongShortSection factor={factor} />
        <Section>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[0.85rem] text-muted">
              IC 均值 {num(fd.ic_mean, 4)}，Rank IC 均值 {num(fd.rank_ic_mean, 4)}，多空最大回撤 {pct(fd.long_short_max_dd)}。
            </p>
            <button type="button" className="text-[0.86rem] font-semibold text-accent hover:underline" onClick={onOpenFull}>
              查看完整报告 →
            </button>
          </div>
        </Section>
      </>
    )
  }

  if (!backtest) return null

  // ----- 回测 -----
  if (tab === 'holdings') {
    const rows = (backtest.symbol_performance ?? []).map((row) => [
      <button
        type="button"
        className="text-left font-semibold text-accent hover:underline"
        onClick={() => onOpenSymbol(row.symbol)}
      >
        {row.symbol}
      </button>,
      row.direction === 'long' ? '多头' : row.direction === 'short' ? '空头' : row.direction ?? '—',
      formatAmount(row.realized_pnl, 0),
      formatAmount(row.unrealized_pnl, 0),
      formatAmount(row.fee, 2),
      num(row.buy_qty, 0),
      num(row.sell_qty, 0),
    ])
    return (
      <Section title="持仓归因">
        <p className="my-2 text-[0.85rem] text-muted">选择标的查看走势、买卖标记与交易记录。</p>
        <DataTable headers={['标的', '方向', '已实现盈亏', '浮动盈亏', '手续费', '买入量', '卖出量']} rows={rows} empty="本次运行没有持仓记录" />
      </Section>
    )
  }

  if (tab === 'trades') {
    return (
      <Section
        title="交易流水"
        head={
          <Button
            size="sm"
            onClick={() => {
              void downloadFile(`/strategy-runs/${backtest.id}/trades.csv`, `${backtest.id}-交易明细.csv`)
              toast('已导出交易 CSV')
            }}
          >
            下载 CSV
          </Button>
        }
      >
        <form
          className="my-2 mb-3 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
          }}
        >
          <Input
            type="search"
            className="min-w-[140px] flex-1"
            value={tradeTable.query}
            onChange={(e) => {
              tradeTable.setQuery(e.target.value)
              tradeTable.setPage(1)
            }}
            placeholder="搜索代码、方向或备注"
            aria-label="搜索交易"
          />
          <Select
            className="w-auto"
            value={direction}
            onChange={(e) => {
              setDirection(e.target.value)
              tradeTable.setPage(1)
            }}
            aria-label="方向筛选"
          >
            <option value="">全部方向</option>
            <option value="buy">买入</option>
            <option value="sell">卖出</option>
          </Select>
          {tradeTable.query || direction ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                tradeTable.setQuery('')
                setDirection('')
                tradeTable.setPage(1)
              }}
            >
              清除
            </Button>
          ) : null}
        </form>
        {tradeTable.visible.length ? (
          <>
            <DataTable
              headers={['交易时间', '标的', '方向', '开平', '价格', '数量', '手续费', '备注']}
              rows={tradeTable.visible.map((trade) => [
                trade.ts,
                <span className="tnum">
                  {trade.symbol}
                </span>,
                <span className={trade.side === 'buy' ? 'font-[650] text-negative' : 'font-[650] text-positive'}>
                  {SIDE_LABEL[trade.side] ?? trade.side}
                </span>,
                OFFSET_LABEL[trade.offset ?? ''] ?? trade.offset ?? '—',
                num(trade.price),
                num(trade.qty, 0),
                num(trade.fee),
                trade.reason ?? '—',
              ])}
            />
            <Pager page={tradeTable.page} pages={tradeTable.pages} total={tradeTable.total} onPage={tradeTable.setPage} />
          </>
        ) : (
          <div className="rounded-lg bg-soft p-6 text-center text-muted">没有符合筛选条件的记录</div>
        )}
      </Section>
    )
  }

  if (tab === 'logs') {
    return (
      <Section
        title="执行日志"
        head={
          <Button size="sm" onClick={exportLogTxt}>
            下载日志
          </Button>
        }
      >
        <div className="mb-3">
          <Input
            type="search"
            className="max-w-[220px]"
            value={logTable.query}
            onChange={(e) => {
              logTable.setQuery(e.target.value)
              logTable.setPage(1)
            }}
            placeholder="搜索关键词"
            aria-label="搜索日志"
          />
        </div>
        {logTable.visible.length ? (
          <>
            <DataTable
              headers={['日期', '级别', '内容']}
              rows={logTable.visible.map((log) => [
                (log.ts ?? '').slice(0, 19) || '—',
                (log.level ?? 'info').toUpperCase(),
                log.message,
              ])}
            />
            <Pager page={logTable.page} pages={logTable.pages} total={logTable.total} onPage={logTable.setPage} />
          </>
        ) : (
          <div className="rounded-lg bg-soft p-6 text-center text-muted">没有符合筛选条件的记录</div>
        )}
      </Section>
    )
  }

  // ----- 概览 -----
  const total = metrics?.total_return ?? strategyStats.total
  const compareRows: React.ReactNode[][] = hasBenchmark
    ? [
        ['累计收益', pct(total), pct(benchStats.total)],
        ['年化收益', pct(metrics?.annual_return ?? strategyStats.annual), pct(benchStats.annual)],
        ['最大回撤', pct(metrics?.max_drawdown ?? strategyStats.drawdown), pct(benchStats.drawdown)],
        ['夏普比率', num(metrics?.sharpe ?? strategyStats.sharpe), num(benchStats.sharpe)],
      ]
    : [
        ['累计收益', pct(total)],
        ['年化收益', pct(metrics?.annual_return ?? strategyStats.annual)],
        ['最大回撤', pct(metrics?.max_drawdown ?? strategyStats.drawdown)],
        ['夏普比率', num(metrics?.sharpe ?? strategyStats.sharpe)],
      ]
  const summary = hasBenchmark
    ? `策略累计收益 ${pct(total)}，同期基准累计收益 ${pct(benchStats.total)}。`
    : `期末权益 ¥${formatAmount(backtest.account_summary?.final_equity ?? null, 0, false)}，共 ${trades.length} 笔模拟交易。`

  return (
    <>
      <MetricStrip
        items={[
          ['年化收益', pct(metrics?.annual_return ?? strategyStats.annual), `累计 ${pct(total)}`],
          ['最大回撤', pct(metrics?.max_drawdown ?? strategyStats.drawdown), hasBenchmark ? `基准 ${pct(benchStats.drawdown)}` : undefined],
          ['夏普比率', num(metrics?.sharpe ?? strategyStats.sharpe), `索提诺 ${num(metrics?.sortino)}`],
        ]}
      />
      <Section
        title="累计收益"
        head={<TabButtons small tabs={RANGES.map((r) => [r.key, r.key] as [string, string])} value={range} onChange={(v) => setRange(v as '1Y' | '3Y' | '全部')} ariaLabel="收益曲线区间" />}
      >
        <div className="mb-1.5 ml-0.5 flex flex-wrap items-center gap-x-4 gap-1 text-[0.81rem] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <i className="inline-block w-[19px] border-t-2 border-[var(--accent)]" />策略
          </span>
          {hasBenchmark ? (
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block w-[19px] border-t-2 border-dashed" style={{ borderColor: PALETTE[1] }} />基准
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1.5">
            <i className="inline-block size-[7px] rounded-full border-[1.6px] border-[var(--accent)]" />交易
          </span>
        </div>
        <EquityChart points={windowed} trades={trades} />
      </Section>
      <DataTable
        headers={hasBenchmark ? ['指标', '策略', `基准（${INDEX_LABEL_TEXT[String(props.bt?.standard_symbol ?? '')] ?? '基准'}）`] : ['指标', '策略']}
        rows={compareRows}
      />
      <div className="mt-3.5 flex flex-wrap items-baseline justify-between gap-4">
        <p className="text-[0.85rem] text-muted">{summary}</p>
        <div className="flex gap-2">
          <button type="button" className="text-[0.86rem] font-semibold text-accent hover:underline" onClick={exportEquityCsv}>
            导出净值 CSV
          </button>
          <button type="button" className="text-[0.86rem] font-semibold text-accent hover:underline" onClick={onOpenFull}>
            查看完整报告 →
          </button>
        </div>
      </div>
    </>
  )
}

// ---------- 因子：分组收益 + 多空曲线 ----------

function GroupChartSection({ groups }: { groups: NonNullable<FactorRunDetail['group_return']> }) {
  const [chosen, setChosen] = React.useState('-1')
  const option = React.useMemo<echarts.EChartsOption>(() => {
    const muted = cssVar('--muted', '#646778')
    const line = cssVar('--line', '#e6e6ef')
    const visible = chosen === '-1' ? groups : groups.filter((g) => String(g.group) === chosen)
    const series = visible.map((group, index) => ({
      name: group.label ?? `第${group.group}组`,
      type: 'line' as const,
      data: (group.cumulative ?? []).map((p) => p.value),
      showSymbol: false,
      lineStyle: { width: 1.7, color: PALETTE[index % PALETTE.length] },
      itemStyle: { color: PALETTE[index % PALETTE.length] },
    }))
    const dates = visible[0]?.cumulative?.map((p) => p.ts.slice(0, 10)) ?? []
    return {
      grid: { left: 50, right: 14, top: 12, bottom: 33 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', label: { backgroundColor: muted } },
        valueFormatter: (value) => pct(value as number, 2),
      },
      xAxis: { type: 'category', data: dates, boundaryGap: false, axisLine: { lineStyle: { color: line } }, axisLabel: { color: muted, fontSize: 11 } },
      yAxis: {
        type: 'value',
        axisLabel: { color: muted, fontSize: 11, formatter: (v: number) => `${(v * 100).toFixed(0)}%` },
        splitLine: { lineStyle: { color: line } },
      },
      series,
    }
  }, [groups, chosen])

  if (!groups.length) {
    return (
      <Section title="分组累计收益">
        <div className="rounded-lg bg-soft p-6 text-center text-muted">本次分析没有分组收益数据。</div>
      </Section>
    )
  }

  const statsRows = groups.map((group) => {
    const values = (group.cumulative ?? []).map((p) => p.value)
    const stats = seriesStats(values)
    return [group.label ?? `第${group.group}组`, pct(stats.total), pct(stats.annual), pct(stats.drawdown)]
  })

  return (
    <Section
      title="分组累计收益"
      head={
        <Select className="w-auto text-[0.85rem]" value={chosen} onChange={(e) => setChosen(e.target.value)} aria-label="展示分组">
          <option value="-1">全部分组</option>
          {groups.map((group) => (
            <option key={group.group} value={String(group.group)}>
              {group.label ?? `第${group.group}组`}
            </option>
          ))}
        </Select>
      }
    >
      <div className="mb-1.5 ml-0.5 flex flex-wrap items-center gap-x-4 gap-1 text-[0.81rem] text-muted">
        {groups.map((group, index) => (
          <span key={group.group} className="inline-flex items-center gap-1.5">
            <i className="inline-block w-[19px] border-t-2" style={{ borderColor: PALETTE[index % PALETTE.length] }} />
            {group.label ?? `第${group.group}组`}
          </span>
        ))}
      </div>
      <Chart option={option} height={280} ariaLabel="分组累计收益曲线" />
      <div className="mt-3">
        <DataTable headers={['组合', '累计收益', '年化收益', '最大回撤']} rows={statsRows} />
      </div>
    </Section>
  )
}

function LongShortSection({ factor }: { factor: FactorRunDetail }) {
  const rc = factor.return_chart
  const seriesList: Array<{ name: string; data: Array<{ ts: string; value: number }>; color: string; dash?: boolean }> = [
    { name: '多头', data: rc?.long ?? [], color: PALETTE[0] },
    { name: '空头', data: rc?.short ?? [], color: PALETTE[2], dash: true },
    { name: '多空对冲', data: rc?.long_short ?? [], color: PALETTE[3] },
  ].filter((s) => s.data.length > 1)
  if (!seriesList.length) return null
  const option: echarts.EChartsOption = {
    grid: { left: 50, right: 14, top: 12, bottom: 33 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'cross' }, valueFormatter: (v) => pct(v as number, 2) },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: seriesList[0].data.map((p) => p.ts.slice(0, 10)),
      axisLabel: { color: cssVar('--muted'), fontSize: 11 },
      axisLine: { lineStyle: { color: cssVar('--line') } },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: cssVar('--muted'), fontSize: 11, formatter: (v: number) => `${(v * 100).toFixed(0)}%` },
      splitLine: { lineStyle: { color: cssVar('--line') } },
    },
    series: seriesList.map((s) => ({
      name: s.name,
      type: 'line' as const,
      data: s.data.map((p) => p.value),
      showSymbol: false,
      lineStyle: { width: 1.7, color: s.color, type: s.dash ? ('dashed' as const) : ('solid' as const) },
      itemStyle: { color: s.color },
    })),
  }
  return (
    <Section title="多空组合累计收益">
      <div className="mb-1.5 ml-0.5 flex flex-wrap items-center gap-x-4 gap-1 text-[0.81rem] text-muted">
        {seriesList.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <i className="inline-block w-[19px] border-t-2" style={{ borderColor: s.color, borderTopStyle: s.dash ? 'dashed' : 'solid' }} />
            {s.name}
          </span>
        ))}
      </div>
      <Chart option={option} height={240} ariaLabel="多空组合累计收益曲线" />
    </Section>
  )
}

// ---------- 因子：IC 分析（序列 + 统计 + 分布/衰减/自相关可折叠） ----------

function IcTab({ factor }: { factor: FactorRunDetail }) {
  const ic = factor.ic_charts?.series ?? []
  const fd = factor.factor_data ?? {}
  const option = React.useMemo<echarts.EChartsOption>(() => {
    const accent = cssVar('--accent', '#6348ca')
    return {
      grid: { left: 50, right: 14, top: 12, bottom: 33 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: ic.map((p) => p.ts.slice(0, 10)),
        axisLabel: { color: cssVar('--muted'), fontSize: 11 },
        axisLine: { lineStyle: { color: cssVar('--line') } },
      },
      yAxis: { type: 'value', axisLabel: { color: cssVar('--muted'), fontSize: 11 }, splitLine: { lineStyle: { color: cssVar('--line') } } },
      series: [
        {
          name: 'IC',
          type: 'line',
          data: ic.map((p) => p.ic),
          showSymbol: false,
          lineStyle: { width: 1.7, color: accent },
          itemStyle: { color: accent },
          markLine: {
            symbol: 'none',
            silent: true,
            lineStyle: { color: cssVar('--muted'), type: 'dashed', opacity: 0.6 },
            data: [{ yAxis: 0 }],
          },
        },
        {
          name: 'Rank IC',
          type: 'line',
          data: ic.map((p) => p.rank_ic),
          showSymbol: false,
          lineStyle: { width: 1.4, color: PALETTE[2], type: 'dashed' },
          itemStyle: { color: PALETTE[2] },
        },
      ],
    }
  }, [ic])

  const positiveRatio = ic.length ? ic.filter((p) => (p.ic ?? 0) > 0).length / ic.length : null
  const barOption = (bins: number[], counts: number[], color: string): echarts.EChartsOption => ({
    grid: { left: 40, right: 10, top: 10, bottom: 24 },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: bins.map((b) => b.toFixed(2)), axisLabel: { color: cssVar('--muted'), fontSize: 10 } },
    yAxis: { type: 'value', axisLabel: { color: cssVar('--muted'), fontSize: 10 }, splitLine: { lineStyle: { color: cssVar('--line') } } },
    series: [{ type: 'bar', data: counts, itemStyle: { color } }],
  })
  const decay = factor.ic_charts?.decay ?? []
  const autocorr = factor.ic_charts?.autocorr ?? []
  const lineOption = (rows: Array<{ lag: number; value: number | null }>, name: string): echarts.EChartsOption => ({
    grid: { left: 40, right: 14, top: 12, bottom: 24 },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', name: name, data: rows.map((r) => `L${r.lag}`), axisLabel: { color: cssVar('--muted'), fontSize: 10 } },
    yAxis: { type: 'value', axisLabel: { color: cssVar('--muted'), fontSize: 10 }, splitLine: { lineStyle: { color: cssVar('--line') } } },
    series: [
      {
        type: 'line',
        data: rows.map((r) => r.value),
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 1.7, color: cssVar('--accent') },
        itemStyle: { color: cssVar('--accent') },
      },
    ],
  })

  return (
    <>
      <MetricStrip
        items={[
          ['IC 均值', num(fd.ic_mean, 4), `标准差 ${num(fd.ic_std, 4)}`],
          ['ICIR', num(fd.icir, 2), `显著性 P ${num(fd.significance_p, 3)}`],
          ['单调性', num(fd.monotonicity, 3), positiveRatio != null ? `正 IC 比例 ${pct(positiveRatio)}` : undefined],
        ]}
      />
      <Section title="IC 时间序列">
        <div className="mb-1.5 ml-0.5 flex flex-wrap items-center gap-x-4 gap-1 text-[0.81rem] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <i className="inline-block w-[19px] border-t-2 border-[var(--accent)]" />IC
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="inline-block w-[19px] border-t-2 border-dashed" style={{ borderColor: PALETTE[2] }} />Rank IC
          </span>
        </div>
        {ic.length ? <Chart option={option} height={240} ariaLabel="IC 时间序列" /> : <div className="rounded-lg bg-soft p-6 text-center text-muted">无 IC 序列数据。</div>}
        <div className="mt-3">
          <DataTable
            headers={['统计项', '结果']}
            rows={[
              ['IC 均值', num(fd.ic_mean, 4)],
              ['IC 标准差', num(fd.ic_std, 4)],
              ['ICIR', num(fd.icir, 2)],
              ['Rank IC 均值', num(fd.rank_ic_mean, 4)],
              ['正 IC 比例', positiveRatio != null ? pct(positiveRatio) : '—'],
              ['显著性 P 值', num(fd.significance_p, 3)],
              ['单调性', num(fd.monotonicity, 3)],
            ]}
          />
        </div>
      </Section>
      <details className="my-4 rounded-[10px] border border-line px-3 py-2.5">
        <summary className="cursor-pointer text-[0.9rem] font-semibold">次要图表：IC 分布 / 衰减 / 自相关</summary>
        <div className="mt-3 grid gap-4">
          {factor.ic_charts?.distribution ? (
            <div>
              <h4 className="mb-1 text-[0.9rem] font-[650]">IC 分布</h4>
              <Chart
                option={barOption(factor.ic_charts.distribution.ic_bins, factor.ic_charts.distribution.ic_counts, cssVar('--accent'))}
                height={180}
                ariaLabel="IC 分布直方图"
              />
            </div>
          ) : null}
          {decay.length ? (
            <div>
              <h4 className="mb-1 text-[0.9rem] font-[650]">IC 衰减</h4>
              <Chart option={lineOption(decay.map((d) => ({ lag: d.lag, value: d.ic })), '滞后')} height={180} ariaLabel="IC 衰减曲线" />
            </div>
          ) : null}
          {autocorr.length ? (
            <div>
              <h4 className="mb-1 text-[0.9rem] font-[650]">因子自相关</h4>
              <Chart option={lineOption(autocorr, '滞后')} height={180} ariaLabel="因子自相关" />
            </div>
          ) : null}
        </div>
      </details>
    </>
  )
}

// ---------- 完整报告 dialog ----------

function FullReport({
  run,
  isFactor,
  equity,
  trades,
  metrics,
  strategyStats,
  snapshotRows,
  onRerun,
  exportEquityCsv,
  exportLogTxt,
}: {
  run: BacktestRunDetail | FactorRunDetail
  isFactor: boolean
  equity: EquityPoint[]
  trades: TradeRecord[]
  metrics: Record<string, number | null | undefined> | null
  strategyStats: { total: number | null; annual: number | null; drawdown: number | null; sharpe: number | null }
  snapshotRows: Array<[string, React.ReactNode]>
  onRerun: () => void
  exportEquityCsv: () => void
  exportLogTxt: () => void
}) {
  const backtest = !isFactor ? (run as BacktestRunDetail) : null
  const factor = isFactor ? (run as FactorRunDetail) : null
  return (
    <div className="grid gap-1">
      <div className="mb-3 flex flex-wrap gap-2">
        {backtest ? (
          <>
            <Button
              size="sm"
              onClick={() => {
                void downloadFile(`/strategy-runs/${run.id}/trades.csv`, `${run.id}-交易明细.csv`)
              }}
            >
              交易 CSV
            </Button>
            <Button size="sm" onClick={exportEquityCsv}>
              净值 CSV
            </Button>
            <Button
              size="sm"
              onClick={() => {
                void downloadFile(`/strategy-runs/${run.id}/report.pdf`, `${run.id}-回测报告.pdf`)
              }}
            >
              报告 PDF
            </Button>
          </>
        ) : null}
        <Button size="sm" onClick={exportLogTxt}>
          日志 TXT
        </Button>
        <Button size="sm" variant="primary" onClick={onRerun}>
          重新运行
        </Button>
      </div>

      {backtest ? (
        <>
          <MetricStrip
            items={[
              ['累计收益', pct(metrics?.total_return ?? strategyStats.total)],
              ['年化收益', pct(metrics?.annual_return ?? strategyStats.annual)],
              ['期末权益', formatAmount(backtest.account_summary?.final_equity ?? null, 0, false)],
              ['最大回撤', pct(metrics?.max_drawdown ?? strategyStats.drawdown)],
              ['夏普比率', num(metrics?.sharpe ?? strategyStats.sharpe)],
              ['交易笔数', String(trades.length)],
              ['索提诺比率', num(metrics?.sortino)],
              ['卡玛比率', num(metrics?.calmar)],
              ['胜率', pct(metrics?.win_rate)],
              ['基准累计收益', pct(metrics?.benchmark_return)],
            ]}
          />
          <Section title="累计收益">
            <EquityChart points={windowPoints(equity, 0)} trades={trades} height={240} />
          </Section>
          <h3 className="mt-4 mb-2 text-[1.05rem] font-[650]">期末持仓</h3>
          <DataTable
            headers={['标的', '方向', '已实现盈亏', '手续费', '买入量', '卖出量']}
            rows={(backtest.symbol_performance ?? []).map((row) => [
              row.symbol,
              row.direction === 'long' ? '多头' : row.direction === 'short' ? '空头' : row.direction ?? '—',
              formatAmount(row.realized_pnl, 0),
              formatAmount(row.fee, 2),
              num(row.buy_qty, 0),
              num(row.sell_qty, 0),
            ])}
            empty="无持仓记录"
          />
          <h3 className="mt-4 mb-2 text-[1.05rem] font-[650]">最近交易 · 前 8 笔</h3>
          <DataTable
            headers={['交易时间', '标的', '方向', '价格', '数量', '备注']}
            rows={trades.slice(0, 8).map((trade) => [
              trade.ts,
              trade.symbol,
              SIDE_LABEL[trade.side] ?? trade.side,
              num(trade.price),
              num(trade.qty, 0),
              trade.reason ?? '—',
            ])}
            empty="无交易"
          />
          <h3 className="mt-4 mb-2 text-[1.05rem] font-[650]">运行日志 · 最近 8 条</h3>
          <DataTable
            headers={['日期', '级别', '内容']}
            rows={(run.log ?? []).slice(0, 8).map((log) => [(log.ts ?? '').slice(0, 19) || '—', (log.level ?? 'info').toUpperCase(), log.message])}
            empty="无日志"
          />
        </>
      ) : factor ? (
        <>
          <MetricStrip
            items={[
              ['IC 均值', num(factor.factor_data?.ic_mean, 4)],
              ['Rank IC 均值', num(factor.factor_data?.rank_ic_mean, 4)],
              ['多空年化', pct(factor.factor_data?.long_short_annual)],
            ]}
          />
          <Section title="分组累计收益">
            <div className="rounded-lg bg-soft p-6 text-center text-muted">分组曲线见报告主视图（分组收益 tab）。</div>
          </Section>
        </>
      ) : null}

      <h3 className="mt-4 mb-2 text-[1.05rem] font-[650]">参数快照</h3>
      <DataTable headers={['参数', '运行时取值']} rows={snapshotRows.map(([k, v]) => [k, <span className="tnum">{v}</span>])} />
      {run.code ? (
        <>
          <h3 className="mt-4 mb-2 text-[1.05rem] font-[650]">代码快照</h3>
          <details className="rounded-lg border border-line">
            <summary className="cursor-pointer px-3 py-2 text-[0.9rem] font-semibold">展开代码（{run.code.split('\n').length} 行）</summary>
            <pre className="max-h-[300px] overflow-auto rounded-b-lg bg-soft p-3 font-mono text-[0.8rem]">{run.code}</pre>
          </details>
        </>
      ) : null}
    </div>
  )
}
