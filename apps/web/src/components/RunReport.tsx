import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight, Download, FileSpreadsheet, FileText, Loader2, Play, Printer,
  RotateCcw, Search, Square, FileChartColumn,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { api, downloadFile } from '@/lib/api'
import type { BacktestParams, EquityPoint, RunProgress, StrategyMetrics, StrategyRunDetail, StrategyRunSummary, Trade } from '@/types/api'
import { Button } from '@/components/ui/button'

const FREQ_LABEL: Record<string, string> = { '1d': '日线', '1w': '周线', '1M': '月线', '1m': '1分钟', '5m': '5分钟', '15m': '15分钟', '60m': '60分钟' }
const BENCH_LABEL: Record<string, string> = { SH000001: '上证指数', '000300.SH': '沪深300', SH000300: '沪深300', SH000905: '中证500' }
import { Input } from '@/components/ui/input'
import { Table, Td, Th, Tr } from '@/components/ui/table'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Progress } from '@/components/ui/progress'
import { EmptyPane, LoadingPane } from '@/components/ui/state'
import { StatusBadge, isActiveStatus } from '@/components/StatusBadge'
import { Chart, chartColors } from '@/components/Chart'
import { toast } from '@/components/ui/toast'
import { fmtInt, fmtMoney, fmtNum, fmtPct, fmtPctPlain } from '@/lib/format'

const PAGE_SIZE = 8
const STAGE_LABEL: Record<string, string> = {
  loading_data: '准备行情数据',
  running: '计算研究结果',
  calculating: '计算绩效指标',
  archiving: '汇总报告',
}

/* ---------- 指标 ---------- */

function seriesMetrics(values: number[], years: number): { total: number; annual: number; maxDrawdown: number; sharpe: number } {
  if (values.length < 3 || years <= 0) return { total: 0, annual: 0, maxDrawdown: 0, sharpe: 0 }
  let peak = values[0]
  let maxDrawdown = 0
  const returns: number[] = []
  for (let i = 1; i < values.length; i++) {
    peak = Math.max(peak, values[i])
    maxDrawdown = Math.min(maxDrawdown, values[i] / peak - 1)
    returns.push(values[i] / values[i - 1] - 1)
  }
  const total = values[values.length - 1] / values[0] - 1
  const average = returns.reduce((a, b) => a + b, 0) / returns.length
  const deviation = Math.sqrt(returns.reduce((a, b) => a + (b - average) ** 2, 0) / returns.length)
  const annual = Math.pow(1 + total, 1 / years) - 1
  const annualization = Math.sqrt(returns.length / years)
  return { total, annual, maxDrawdown, sharpe: deviation ? (average / deviation) * annualization : 0 }
}

function yearsBetween(start: string, end: string): number {
  const a = new Date(start).getTime()
  const b = new Date(end).getTime()
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 1
  return Math.max((b - a) / (365.25 * 86400000), 1 / 365.25)
}

/* ---------- 大指标卡（dt 小灰字 + dd 大数字，三列分隔线） ---------- */
function ScoreCards({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-3 divide-x divide-line border-b border-line py-5">
      {items.map(([label, value]) => (
        <div key={label} className="px-4 first:pl-1 last:pr-1">
          <dt className="text-sm text-muted">{label}</dt>
          <dd className="tnum mt-1 overflow-hidden text-2xl font-semibold leading-tight tracking-tight text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/* ---------- 累计收益图（策略实线渐变 + 基准虚线 + 交易点 + range 切换 + 十字线 tooltip） ---------- */
function ReturnChart({
  equity,
  trades,
  range,
  onRangeChange,
  benchmarkName,
  height = 230,
}: {
  equity: EquityPoint[]
  trades: Trade[]
  range: '1Y' | '3Y' | 'all'
  onRangeChange: (r: '1Y' | '3Y' | 'all') => void
  benchmarkName: string | null
  height?: number
}) {
  const hasBenchmark = equity.some((p) => p.benchmark != null)
  const points = useMemo(() => {
    if (range === 'all' || equity.length === 0) return equity
    const lastTs = new Date(equity[equity.length - 1].ts)
    lastTs.setFullYear(lastTs.getFullYear() - Number(range[0]))
    const cutoff = lastTs.toISOString().slice(0, 10)
    const subset = equity.filter((p) => p.ts.slice(0, 10) >= cutoff)
    return subset.length > 1 ? subset : equity
  }, [equity, range])

  const option = useMemo(() => {
    if (points.length < 2) return null
    const base0 = points[0].equity || 1
    const bench0 = points[0].benchmark ?? base0
    const strategy = points.map((p) => +(p.equity / base0 - 1).toFixed(6))
    const benchmark = hasBenchmark ? points.map((p) => +((p.benchmark ?? bench0) / bench0 - 1).toFixed(6)) : []
    // 交易点标记：按日期对齐到最近点位
    const markers = trades
      .map((t) => {
        const date = t.ts.slice(0, 10)
        const idx = points.findIndex((p) => p.ts.slice(0, 10) >= date)
        if (idx < 0 || date < points[0].ts.slice(0, 10)) return null
        return { idx, side: t.side }
      })
      .filter((m): m is { idx: number; side: 'buy' | 'sell' } => m != null)
    const markerByIndex = new Map<number, number>()
    for (const m of markers) markerByIndex.set(m.idx, (markerByIndex.get(m.idx) ?? 0) + 1)

    return {
      grid: { left: 10, right: 14, top: 14, bottom: 26, containLabel: true },
      tooltip: {
        trigger: 'axis' as const,
        axisPointer: { type: 'cross' as const, label: { backgroundColor: 'transparent' } },
        formatter: (params: any) => {
          const arr = Array.isArray(params) ? params : [params]
          const i = arr[0]?.dataIndex ?? 0
          const date = points[i]?.ts.slice(0, 10) ?? ''
          const rows: string[] = [`<b>${date}</b>`]
          rows.push(`策略收益&nbsp;&nbsp;<b>${fmtPct(strategy[i])}</b>`)
          if (hasBenchmark) rows.push(`${benchmarkName ?? '基准'}&nbsp;&nbsp;<b>${fmtPct(benchmark[i])}</b>`)
          rows.push(`策略权益&nbsp;&nbsp;<b>${fmtMoney(points[i]?.equity)}</b>`)
          if (markerByIndex.has(i)) rows.push(`附近交易&nbsp;&nbsp;<b>${markerByIndex.get(i)} 笔</b>`)
          return `<div style="font-size:11px;line-height:1.8">${rows.join('<br/>')}</div>`
        },
      },
      xAxis: {
        type: 'category' as const,
        data: points.map((p) => p.ts.slice(0, 10)),
        boundaryGap: false,
        axisLine: { lineStyle: { color: chartColors.line } },
        axisLabel: { color: chartColors.text, fontSize: 10, formatter: (v: string) => v.slice(0, 7) },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value' as const,
        axisLabel: { color: chartColors.text, fontSize: 10, formatter: (v: number) => fmtPctPlain(v, 0) },
        splitLine: { lineStyle: { color: chartColors.line, type: 'dashed' as const } },
      },
      series: [
        {
          name: '策略',
          type: 'line' as const,
          data: strategy,
          showSymbol: false,
          symbolSize: 5,
          lineStyle: { width: 1.8, color: '#755bd9' },
          itemStyle: { color: '#755bd9' },
          areaStyle: { color: { type: 'linear' as const, x: 0, y: 0, x2: 0, y2: 1, colorStops: [
            { offset: 0, color: 'rgba(112, 88, 211, 0.20)' },
            { offset: 1, color: 'rgba(112, 88, 211, 0.02)' },
          ] } },
          markPoint: markers.length
            ? {
                symbol: 'circle',
                symbolSize: 5,
                itemStyle: { color: '#fff', borderColor: '#8e78d6', borderWidth: 1.2 },
                data: [...new Set(markers.map((m) => m.idx))].map((idx) => ({ name: '', coord: [idx, strategy[idx]] })),
              }
            : undefined,
        },
        ...(hasBenchmark
          ? [
              {
                name: benchmarkName ?? '基准',
                type: 'line' as const,
                data: benchmark,
                showSymbol: false,
                lineStyle: { width: 1.5, color: '#8790aa', type: 'dashed' as const },
                itemStyle: { color: '#8790aa' },
              },
            ]
          : []),
      ],
    }
  }, [points, trades, hasBenchmark, benchmarkName])

  return (
    <section className="py-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[17px] font-semibold leading-tight text-ink">累计收益</h3>
        <div className="inline-flex overflow-hidden rounded-lg border border-line bg-surface-2" role="group" aria-label="曲线时间范围">
          {(['1Y', '3Y', 'all'] as const).map((r) => (
            <button
              key={r}
              onClick={() => onRangeChange(r)}
              aria-pressed={range === r}
              className={cn('px-2.5 py-1 text-xs transition-colors', range === r ? 'bg-accent-tint text-accent-strong' : 'text-muted hover:bg-surface-3')}
            >
              {r === 'all' ? '全部' : r}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1.5 px-4 pb-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5 before:h-0 before:w-5 before:border-t-2 before:border-solid before:border-[#755bd9]">策略</span>
        {hasBenchmark && (
          <span className="inline-flex items-center gap-1.5 before:h-0 before:w-5 before:border-t-2 before:border-dashed before:border-[#8790aa]">{benchmarkName ?? '基准'}</span>
        )}
      </div>
      {option ? (
        <Chart option={option} height={height} />
      ) : (
        <EmptyPane title="暂无净值数据" />
      )}
    </section>
  )
}

/* ---------- 对比表 ---------- */
function Comparison({ strategy, benchmark, benchmarkName }: { strategy: StrategyMetrics; benchmark: { annual: number; maxDrawdown: number; sharpe: number } | null; benchmarkName: string | null }) {
  if (!benchmark || strategy.annual_return == null) return null
  return (
    <div className="mt-4">
      <Table>
        <thead>
          <tr>
            <Th>指标</Th>
            <Th>策略</Th>
            <Th>基准（{benchmarkName ?? '基准'}）</Th>
          </tr>
        </thead>
        <tbody>
          <Tr>
            <Td className="text-muted">年化收益</Td>
            <Td className="font-medium">{fmtPct(strategy.annual_return, 1)}</Td>
            <Td>{fmtPct(benchmark.annual, 1)}</Td>
          </Tr>
          <Tr>
            <Td className="text-muted">最大回撤</Td>
            <Td className="font-medium">{strategy.max_drawdown != null ? fmtPctPlain(strategy.max_drawdown, 1) : '—'}</Td>
            <Td>{fmtPctPlain(benchmark.maxDrawdown, 1)}</Td>
          </Tr>
          <Tr>
            <Td className="text-muted">夏普比率</Td>
            <Td className="font-medium">{fmtNum(strategy.sharpe)}</Td>
            <Td>{fmtNum(benchmark.sharpe)}</Td>
          </Tr>
        </tbody>
      </Table>
    </div>
  )
}

/* ---------- 标的详情 dialog（K 线 + 买卖标记 + 交易时间线） ---------- */
function HoldingDialog({ run, symbol, onClose }: { run: StrategyRunDetail; symbol: string; onClose: () => void }) {
  const [bars, setBars] = useState<{ ts: string; o: number; h: number; l: number; c: number }[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const symbolTrades = useMemo(() => run.trades.filter((t) => t.symbol === symbol), [run, symbol])
  const perf = run.symbol_performance.find((s) => s.symbol === symbol)

  useEffect(() => {
    setBars(null)
    setError(null)
    api
      .get<{ bars: { ts: string; o: number; h: number; l: number; c: number }[] }>('/market/klines', {
        market: run.market,
        symbol,
        period: '1d',
        limit: 250,
        end_date: String(run.params?.period_end ?? ''),
      })
      .then((r) => setBars(r.bars))
      .catch((e) => setError(e))
  }, [run, symbol])

  const option = useMemo(() => {
    if (!bars?.length) return null
    const markers = symbolTrades.map((t) => {
      const date = t.ts.slice(0, 10)
      const idx = bars.findIndex((b) => b.ts.slice(0, 10) >= date)
      if (idx < 0) return null
      return { idx, buy: t.side === 'buy', value: bars[idx].c }
    })
    return {
      grid: { left: 8, right: 12, top: 16, bottom: 24, containLabel: true },
      tooltip: { trigger: 'axis' as const },
      xAxis: { type: 'category' as const, data: bars.map((b) => b.ts.slice(0, 10)), axisLabel: { color: chartColors.text, fontSize: 10 } },
      yAxis: { type: 'value' as const, scale: true, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
      series: [
        {
          type: 'candlestick' as const,
          data: bars.map((b) => [b.o, b.c, b.l, b.h]),
          itemStyle: { color: '#b74d56', color0: '#30856a', borderColor: '#b74d56', borderColor0: '#30856a' },
        },
        ...(markers.some(Boolean)
          ? [
              {
                type: 'scatter' as const,
                symbol: 'triangle' as const,
                symbolSize: 9,
                data: markers.filter(Boolean).map((m) => ({
                  value: [m!.idx, m!.buy ? bars[m!.idx].l * 0.985 : bars[m!.idx].h * 1.015],
                  itemStyle: {
                    color: m!.buy ? '#b74d56' : '#30856a',
                    opacity: 0.95,
                    rotate: m!.buy ? 0 : 180,
                  },
                })),
                tooltip: { show: false },
              },
            ]
          : []),
      ],
    }
  }, [bars, symbolTrades])

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[min(44rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>
            {symbol} · 标的详情
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="grid max-h-[70dvh] gap-4 overflow-y-auto">
          <div className="grid grid-cols-3 divide-x divide-line">
            {[
              ['已实现盈亏', fmtMoney(perf?.realized_pnl ?? null)],
              ['浮动盈亏', fmtMoney(perf?.unrealized_pnl ?? null)],
              ['交易笔数', String(symbolTrades.length)],
            ].map(([l, v]) => (
              <div key={l} className="px-4 first:pl-0">
                <p className="text-sm text-muted">{l}</p>
                <p className="tnum mt-0.5 text-xl font-semibold text-ink">{v}</p>
              </div>
            ))}
          </div>
          <div>
            <h3 className="mb-1 text-[15px] font-semibold text-ink">回测区间日 K 线</h3>
            <p className="mb-2 text-xs text-muted">红色▲买入 · 绿色▼卖出</p>
            {error ? (
              <p className="rounded-lg bg-surface-3 px-3 py-6 text-center text-xs text-muted">该标的行情暂不可用（{String((error as Error).message).slice(0, 60)}）</p>
            ) : option ? (
              <Chart option={option} height={200} />
            ) : (
              <LoadingPane />
            )}
          </div>
          <div>
            <h3 className="mb-1.5 text-[15px] font-semibold text-ink">交易时间线</h3>
            <Table>
              <thead>
                <tr>
                  <Th>时间</Th>
                  <Th>方向</Th>
                  <Th>开平</Th>
                  <Th>价格</Th>
                  <Th>数量</Th>
                  <Th>手续费</Th>
                  <Th>备注</Th>
                </tr>
              </thead>
              <tbody>
                {symbolTrades.map((t, i) => (
                  <Tr key={i}>
                    <Td className="tnum text-muted">{t.ts}</Td>
                    <Td className={t.side === 'buy' ? 'text-down' : 'text-up'}>{t.side === 'buy' ? '买入' : '卖出'}</Td>
                    <Td className="text-muted">{t.offset === 'open' ? '开仓' : '平仓'}</Td>
                    <Td className="tnum">{fmtNum(t.price)}</Td>
                    <Td className="tnum">{fmtInt(t.qty)}</Td>
                    <Td className="tnum text-muted">{fmtNum(t.fee)}</Td>
                    <Td className="text-xs text-muted">{t.reason}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

/* ---------- 导出 ---------- */
function csv(rows: (string | number)[][]): string {
  return '\uFEFF' + rows.map((row) => row.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\r\n')
}

/* ---------- 主组件 ---------- */
export interface RunReportProps {
  title: string
  summary: StrategyRunSummary
  detail: StrategyRunDetail | null
  detailLoading?: boolean
  progress?: RunProgress | null
  onRerun?: () => void
  onCancel?: () => void
  className?: string
}

export function RunReport({ title, summary, detail, detailLoading, progress, onRerun, onCancel, className }: RunReportProps) {
  const [tab, setTab] = useState<'overview' | 'positions' | 'trades' | 'logs'>('overview')
  const [range, setRange] = useState<'1Y' | '3Y' | 'all'>('all')
  const [tradeQuery, setTradeQuery] = useState('')
  const [tradePage, setTradePage] = useState(0)
  const [logQuery, setLogQuery] = useState('')
  const [logPage, setLogPage] = useState(0)
  const [fullOpen, setFullOpen] = useState(false)
  const [holdingSymbol, setHoldingSymbol] = useState<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)

  const active = isActiveStatus(summary.status)
  const done = summary.status === 'succeeded'
  const m = detail?.metrics ?? null
  const bp = ((detail?.params as { backtest?: BacktestParams } | undefined)?.backtest
    ?? (detail?.params as unknown as BacktestParams | undefined)) as BacktestParams | undefined

  const benchmarkMetrics = useMemo(() => {
    if (!detail?.equity?.length || !detail.equity.some((p) => p.benchmark != null)) return null
    const years = yearsBetween(String(detail.params?.period_start ?? detail.equity[0].ts), String(detail.params?.period_end ?? detail.equity[detail.equity.length - 1].ts))
    return seriesMetrics(detail.equity.map((p) => p.benchmark ?? 0), years)
  }, [detail])

  const benchmarkName = detail?.params?.benchmark ? '基准' : null

  const filteredTrades = useMemo(() => {
    const q = tradeQuery.trim().toLowerCase()
    return (detail?.trades ?? []).filter((t) => !q || Object.values(t).join(' ').toLowerCase().includes(q))
  }, [detail, tradeQuery])
  const filteredLogs = useMemo(() => {
    const q = logQuery.trim().toLowerCase()
    return (detail?.log ?? []).filter((l) => !q || `${l.ts} ${l.level} ${l.message}`.toLowerCase().includes(q))
  }, [detail, logQuery])

  const exportCurveCsv = () => {
    if (!detail) return
    const rows = detail.equity.map((p) => [p.ts.slice(0, 10), (p.equity / (detail.equity[0]?.equity || 1)).toFixed(6), ...(p.benchmark != null ? [(p.benchmark / (detail.equity[0]?.benchmark || 1)).toFixed(6)] : []), p.equity.toFixed(2)])
    const blob = new Blob([csv([['日期', '策略净值', ...(benchmarkMetrics ? ['基准净值'] : []), '策略权益'], ...rows])], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${summary.id}-净值曲线.csv`
    a.click()
    toast.success('已导出净值曲线')
  }
  const exportLogsTxt = () => {
    if (!detail) return
    const blob = new Blob([detail.log.map((l) => `${l.ts}  ${l.level}  ${l.message}`).join('\n')], { type: 'text/plain;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${summary.id}-策略日志.txt`
    a.click()
    toast.success('已导出策略日志')
  }

  const stage = progress
    ? `${STAGE_LABEL[progress.stage] ?? progress.stage}${progress.message ? ` · ${progress.message}` : ''}`
    : summary.status === 'queued'
      ? '等待可用算力'
      : '运行中'

  return (
    <div className={cn('flex min-h-0 min-w-0 flex-col', className)}>
      {/* 头部 */}
      <header className="flex min-h-14 items-center justify-between gap-3 border-b border-line px-4 py-3 lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <FileChartColumn size={16} className="shrink-0 text-accent" />
          <strong className="whitespace-nowrap text-[15px] text-ink">回测报告</strong>
          <StatusBadge status={summary.status} />
        </div>
        {done && (
          <DropdownMenu open={exportOpen} onOpenChange={setExportOpen}>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Download size={13} /> 导出
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onSelect={() => void downloadFile(`/strategy-runs/${summary.id}/trades.csv`, `${summary.id}-交易明细.csv`).catch((e) => toast.error(e.message))}
              >
                <FileSpreadsheet size={13} /> 完整交易 CSV
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => exportCurveCsv()}>
                <FileSpreadsheet size={13} /> 净值曲线 CSV
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => exportLogsTxt()}>
                <FileText size={13} /> 策略日志 TXT
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { setExportOpen(false); setFullOpen(true) }}>
                <FileChartColumn size={13} /> 报告与 PDF
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:px-6">
        <h2 className="text-[clamp(22px,1.85vw,30px)] font-semibold leading-snug tracking-[-0.025em] text-ink">{title}</h2>
        {detail && (
          <p className="tnum mb-4 mt-1.5 text-sm text-muted">
            {String(detail.params?.period_start ?? '—').slice(0, 7).replace('-', '.')} – {String(detail.params?.period_end ?? '—').slice(0, 7).replace('-', '.')}
            <span className="mx-1.5 text-muted/40">│</span>
            {detail.data_version || 'SYNTHETIC-v2'}（合成数据，研究演示用）
          </p>
        )}

        {/* 未完成 / 终态未产出 */}
        {active && (
          <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
            <div className="grid size-9 place-items-center rounded-lg bg-accent-tint text-accent">
              <Loader2 size={17} className="animate-spin" />
            </div>
            <h3 className="font-semibold text-ink">{stage}</h3>
            <Progress value={progress?.percent ?? summary.progress?.percent ?? null} className="w-56" indeterminate={(progress?.percent ?? summary.progress?.percent) == null} />
            <span className="tnum text-xs text-muted">{progress?.percent ?? summary.progress?.percent ?? ''}{progress?.percent != null ? '%' : ''}</span>
            {onCancel && (
              <Button variant="danger" size="sm" onClick={onCancel}>
                <Square size={12} /> 取消运行
              </Button>
            )}
          </div>
        )}
        {!active && !done && (
          <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
            <div className="grid size-9 place-items-center rounded-lg bg-accent-tint text-accent">
              <FileChartColumn size={17} />
            </div>
            <h3 className="font-semibold text-ink">{summary.status === 'cancelled' ? '已取消' : '未生成报告'}</h3>
            <p className="text-[13px] text-muted">
              {summary.status === 'cancelled' ? '运行已取消，未生成完整报告。' : detail?.error ? `运行失败：${detail.error}` : '运行失败，请查看参数并重新发起运行。'}
            </p>
            {onRerun && (
              <Button variant="default" size="sm" onClick={onRerun}>
                <RotateCcw size={12} /> 重新运行
              </Button>
            )}
          </div>
        )}

        {/* 已完成：tabs */}
        {done && (
          <>
            <div className="mb-1 flex gap-1 border-b border-line pb-1.5">
              {([
                ['overview', '概览'],
                ['positions', '持仓'],
                ['trades', '交易'],
                ['logs', '日志'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setTab(key)}
                  aria-pressed={tab === key}
                  className={cn('min-w-16 rounded-[10px] px-3.5 py-2 text-[13px] transition-colors', tab === key ? 'bg-accent-tint font-medium text-accent-strong' : 'text-muted hover:text-ink')}
                >
                  {label}
                </button>
              ))}
            </div>

            {detailLoading && !detail ? (
              <LoadingPane className="py-20" label="加载报告数据…" />
            ) : !detail ? (
              <EmptyPane className="py-20" title="报告数据不可用" hint="稍后刷新重试" />
            ) : tab === 'overview' ? (
              <div>
                {m && (
                  <ScoreCards
                    items={[
                      ['年化收益', fmtPct(m.annual_return, 1)],
                      ['最大回撤', m.max_drawdown != null ? fmtPctPlain(m.max_drawdown, 1) : '—'],
                      ['夏普比率', fmtNum(m.sharpe)],
                    ]}
                  />
                )}
                <ReturnChart equity={detail.equity} trades={detail.trades} range={range} onRangeChange={setRange} benchmarkName={benchmarkName} />
                {m && <Comparison strategy={m} benchmark={benchmarkMetrics} benchmarkName={benchmarkName} />}
                <p className="my-4 text-sm leading-relaxed text-muted">
                  策略区间累计收益 {fmtPct(m?.total_return, 1)}
                  {benchmarkMetrics ? `，基准同期累计收益 ${fmtPct(benchmarkMetrics.total, 1)}` : ''}。
                </p>
                <div className="flex justify-end">
                  <Button variant="link" size="sm" onClick={() => setFullOpen(true)}>
                    查看完整报告 <ChevronRight size={13} />
                  </Button>
                </div>
              </div>
            ) : tab === 'positions' ? (
              <div className="grid gap-3.5 pt-4">
                <h3 className="text-[17px] font-semibold text-ink">期末持仓与标的收益</h3>
                {detail.symbol_performance.length === 0 ? (
                  <EmptyPane title="本次运行无持仓" />
                ) : (
                  <Table>
                    <thead>
                      <tr>
                        <Th>标的</Th>
                        <Th>方向</Th>
                        <Th>已实现盈亏</Th>
                        <Th>浮动盈亏</Th>
                        <Th>手续费</Th>
                        <Th>净盈亏</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.symbol_performance.map((s) => (
                        <Tr key={s.symbol} className="cursor-pointer" onClick={() => setHoldingSymbol(s.symbol)}>
                          <Td>
                            <span className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
                              {s.symbol} <ChevronRight size={12} />
                            </span>
                          </Td>
                          <Td className="text-muted">{s.direction}</Td>
                          <Td className={cn('tnum', s.realized_pnl >= 0 ? 'text-up' : 'text-down')}>{fmtMoney(s.realized_pnl)}</Td>
                          <Td className={cn('tnum', s.unrealized_pnl >= 0 ? 'text-up' : 'text-down')}>{fmtMoney(s.unrealized_pnl)}</Td>
                          <Td className="tnum text-muted">{fmtMoney(s.fee)}</Td>
                          <Td className={cn('tnum font-medium', s.net_pnl >= 0 ? 'text-up' : 'text-down')}>{fmtMoney(s.net_pnl)}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </div>
            ) : (
              <SearchableTable
                kind={tab}
                trades={filteredTrades}
                logs={filteredLogs}
                query={tab === 'trades' ? tradeQuery : logQuery}
                onQuery={(v) => (tab === 'trades' ? (setTradeQuery(v), setTradePage(0)) : (setLogQuery(v), setLogPage(0)))}
                page={tab === 'trades' ? tradePage : logPage}
                onPage={(p) => (tab === 'trades' ? setTradePage(p) : setLogPage(p))}
              />
            )}
          </>
        )}
      </div>

      {/* 完整报告 dialog */}
      {detail && m && (
        <Dialog open={fullOpen} onOpenChange={setFullOpen}>
          <DialogContent className="w-[min(52rem,calc(100vw-2rem))]">
            <DialogHeader>
              <DialogTitle>完整回测报告</DialogTitle>
            </DialogHeader>
            <DialogBody className="grid max-h-[72dvh] gap-4 overflow-y-auto">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight text-ink">{title}</h2>
                <p className="tnum mt-1 text-[13px] text-muted">
                  {String(detail.params?.period_start ?? '—')} 至 {String(detail.params?.period_end ?? '—')} · {detail.data_version} · {summary.id}
                </p>
              </div>
              <ScoreCards
                items={[
                  ['累计收益', fmtPct(m.total_return, 1)],
                  ['最终权益', fmtMoney(detail.account_summary?.final_equity)],
                  ['交易笔数', String(detail.trades.length)],
                ]}
              />
              <Comparison strategy={m} benchmark={benchmarkMetrics} benchmarkName={benchmarkName} />
              <ScoreCards
                items={[
                  ['最大回撤', m.max_drawdown != null ? fmtPctPlain(m.max_drawdown, 1) : '—'],
                  ['索提诺比率', fmtNum(m.sortino)],
                  ['卡玛比率', fmtNum(m.calmar)],
                ]}
              />
              <ReturnChart equity={detail.equity} trades={detail.trades} range="all" onRangeChange={() => undefined} benchmarkName={benchmarkName} height={190} />
              <div>
                <h3 className="mb-1.5 text-[15px] font-semibold text-ink">运行参数快照</h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>初始资金</Th>
                      <Th>基准</Th>
                      <Th>频率</Th>
                      <Th>滑点</Th>
                      <Th>手续费倍率</Th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <Td className="tnum">{fmtMoney(Number(bp?.init_balance ?? 0))}</Td>
                      <Td>{BENCH_LABEL[bp?.standard_symbol ?? ''] ?? bp?.standard_symbol ?? '—'}</Td>
                      <Td>{FREQ_LABEL[bp?.frequency ?? ''] ?? bp?.frequency ?? '日线'}</Td>
                      <Td className="tnum">{bp?.slippage != null ? String(bp.slippage) : '—'}</Td>
                      <Td className="tnum">{bp?.commission_rate != null ? `×${bp.commission_rate}` : '—'}</Td>
                    </tr>
                  </tbody>
                </Table>
              </div>
              {detail.code && (
                <details className="rounded-xl border border-line bg-surface-2 px-3 py-2">
                  <summary className="cursor-pointer text-[13px] font-medium text-ink">代码快照</summary>
                  <pre className="mt-2 max-h-44 overflow-auto font-mono text-xs leading-relaxed text-muted">{detail.code}</pre>
                </details>
              )}
              <div>
                <h3 className="mb-1.5 text-[15px] font-semibold text-ink">期末持仓与标的收益</h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>标的</Th>
                      <Th>方向</Th>
                      <Th>已实现盈亏</Th>
                      <Th>净盈亏</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.symbol_performance.map((s) => (
                      <Tr key={s.symbol}>
                        <Td className="font-medium">{s.symbol}</Td>
                        <Td className="text-muted">{s.direction}</Td>
                        <Td className="tnum">{fmtMoney(s.realized_pnl)}</Td>
                        <Td className="tnum">{fmtMoney(s.net_pnl)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </div>
              <div>
                <h3 className="mb-1.5 text-[15px] font-semibold text-ink">
                  交易明细 <small className="text-xs font-normal text-muted">最近 8 笔</small>
                </h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>时间</Th>
                      <Th>标的</Th>
                      <Th>方向</Th>
                      <Th>价格</Th>
                      <Th>数量</Th>
                      <Th>备注</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.trades.slice(0, 8).map((t, i) => (
                      <Tr key={i}>
                        <Td className="tnum text-muted">{t.ts}</Td>
                        <Td className="font-medium">{t.symbol}</Td>
                        <Td className={t.side === 'buy' ? 'text-down' : 'text-up'}>{t.side === 'buy' ? '买入' : '卖出'}</Td>
                        <Td className="tnum">{fmtNum(t.price)}</Td>
                        <Td className="tnum">{fmtInt(t.qty)}</Td>
                        <Td className="text-xs text-muted">{t.reason}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </div>
              <div>
                <h3 className="mb-1.5 text-[15px] font-semibold text-ink">
                  运行日志 <small className="text-xs font-normal text-muted">最近 5 条</small>
                </h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>时间</Th>
                      <Th>级别</Th>
                      <Th>日志</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.log.slice(0, 5).map((l, i) => (
                      <Tr key={i}>
                        <Td className="tnum text-muted">{l.ts}</Td>
                        <Td>{l.level}</Td>
                        <Td className="text-muted">{l.message}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </DialogBody>
            <DialogFooter className="justify-start gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void downloadFile(`/strategy-runs/${summary.id}/trades.csv`, `${summary.id}-交易明细.csv`).catch((e) => toast.error(e.message))}
              >
                <Download size={13} /> 下载完整交易 CSV
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void downloadFile(`/strategy-runs/${summary.id}/report.pdf`, `${summary.id}-回测报告.pdf`).catch((e) => toast.error(e.message))}
              >
                <FileText size={13} /> 下载 PDF
              </Button>
              <Button variant="ghost" size="sm" onClick={() => window.print()}>
                <Printer size={13} /> 打印
              </Button>
              {onRerun && (
                <Button variant="secondary" size="sm" onClick={onRerun}>
                  <Play size={12} /> 重新运行
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* 标的详情 */}
      {holdingSymbol && detail && <HoldingDialog run={detail} symbol={holdingSymbol} onClose={() => setHoldingSymbol(null)} />}
    </div>
  )
}

/* ---------- 交易 / 日志：搜索 + 分页（每页 8 条） ---------- */
function SearchableTable({
  kind,
  trades,
  logs,
  query,
  onQuery,
  page,
  onPage,
}: {
  kind: 'trades' | 'logs'
  trades: Trade[]
  logs: { ts: string; level: string; message: string }[]
  query: string
  onQuery: (v: string) => void
  page: number
  onPage: (p: number) => void
}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = kind === 'trades' ? trades : logs
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const pageRows = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  return (
    <div className="grid gap-3.5 pt-4">
      <h3 className="text-[17px] font-semibold text-ink">{kind === 'trades' ? '交易时间线' : '策略日志'}</h3>
      <div className="flex items-center gap-2">
        <div className="relative w-60">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted/60" />
          <Input value={query} onChange={(e) => onQuery(e.target.value)} placeholder={kind === 'trades' ? '搜索标的、代码、方向' : '搜索日志内容'} className="h-8 pl-7 text-xs" />
        </div>
      </div>
      <Table>
        {kind === 'trades' ? (
          <>
            <thead>
              <tr>
                <Th>时间</Th>
                <Th>标的</Th>
                <Th>方向</Th>
                <Th>开平</Th>
                <Th>价格</Th>
                <Th>数量</Th>
                <Th>手续费</Th>
                <Th>备注</Th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((t: any, i: number) => (
                <Tr key={i}>
                  <Td className="tnum whitespace-nowrap text-muted">{t.ts}</Td>
                  <Td className="font-medium">{t.symbol}</Td>
                  <Td className={t.side === 'buy' ? 'text-down' : 'text-up'}>{t.side === 'buy' ? '买入' : '卖出'}</Td>
                  <Td className="text-muted">{t.offset === 'open' ? '开仓' : '平仓'}</Td>
                  <Td className="tnum">{fmtNum(t.price)}</Td>
                  <Td className="tnum">{fmtInt(t.qty)}</Td>
                  <Td className="tnum text-muted">{fmtNum(t.fee)}</Td>
                  <Td className="max-w-40 truncate text-xs text-muted" title={t.reason}>{t.reason}</Td>
                </Tr>
              ))}
              {pageRows.length === 0 && (
                <tr>
                  <Td colSpan={8} className="py-8 text-center text-muted">暂无记录</Td>
                </tr>
              )}
            </tbody>
          </>
        ) : (
          <>
            <thead>
              <tr>
                <Th>时间</Th>
                <Th>级别</Th>
                <Th>日志</Th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((l: any, i: number) => (
                <Tr key={i}>
                  <Td className="tnum whitespace-nowrap text-muted">{l.ts}</Td>
                  <Td>{l.level}</Td>
                  <Td className="text-muted">{l.message}</Td>
                </Tr>
              ))}
              {pageRows.length === 0 && (
                <tr>
                  <Td colSpan={3} className="py-8 text-center text-muted">暂无记录</Td>
                </tr>
              )}
            </tbody>
          </>
        )}
      </Table>
      <div className="flex items-center justify-end gap-2">
        <span className="tnum mr-1 text-xs text-muted">共 {rows.length} 条 · {page + 1}/{pages}</span>
        <Button variant="outline" size="sm" disabled={page === 0} onClick={() => onPage(page - 1)}>上一页</Button>
        <Button variant="outline" size="sm" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>下一页</Button>
      </div>
    </div>
  )
}
