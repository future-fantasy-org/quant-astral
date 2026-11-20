/*
 * Qube 行情页（/market）——对齐 prototype/sol-6.2 market.js/market.css 行情部分：
 * 左标的列表（市场 tab + 搜索）右详情（快照头部 + 周期 tab + 蜡烛主图 + 副图开关 +
 * 五档盘口 + 上下文 tabs），真实数据来自 /market/**（数据源标注 akshare|synthetic）。
 */
import * as React from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { formatPrice, toMinus } from '@/lib/format'
import { Icon } from '@/lib/icons'
import { useAppStore } from '@/store/app'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty, ListState } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type {
  CloseQuote,
  IntradayResponse,
  InstrumentsPage,
  KlinesResponse,
  MarketBar,
  MarketContextResponse,
  MarketSnapshot,
} from '@/types/api'
import { cssColor, downColor, EChart, upColor } from './echart'
import type { EChartsCoreOption } from './echart'

// ---------- 常量 ----------

const MARKET_TABS = [
  { key: 'all', label: '全部' },
  { key: 'stock', label: 'A 股' },
  { key: 'etf', label: 'ETF' },
  { key: 'futures', label: '期货' },
] as const

const PERIODS = ['分时', '1分钟', '5分钟', '15分钟', '60分钟', '日K', '周K', '月K'] as const
type Period = (typeof PERIODS)[number]

const PERIOD_API: Record<Period, '1m' | '5m' | '15m' | '60m' | '1d' | '1w' | '1M' | null> = {
  分时: null,
  '1分钟': '1m',
  '5分钟': '5m',
  '15分钟': '15m',
  '60分钟': '60m',
  日K: '1d',
  周K: '1w',
  月K: '1M',
}

const OVERLAYS = ['无', 'MA', 'EMA', 'BOLL'] as const
type Overlay = (typeof OVERLAYS)[number]

const SUB_PANES = ['VOL', 'MACD', 'RSI', 'KDJ'] as const
type SubPane = (typeof SUB_PANES)[number]

const CONTEXT_TABS = ['盘口', '风险', '事件', '资金', '持仓'] as const
type ContextTab = (typeof CONTEXT_TABS)[number]
const CONTEXT_TOPIC: Record<Exclude<ContextTab, '盘口'>, string> = {
  风险: 'risk',
  事件: 'events',
  资金: 'flows',
  持仓: 'positions',
}

export const MARKET_LABEL: Record<string, string> = { stock: 'A 股', etf: 'ETF', futures: '期货', index: '指数' }
export const marketLabel = (m: string) => MARKET_LABEL[m] ?? m

// ---------- 展示 helpers（部分导出给仿真页复用） ----------

/** 涨红跌绿（A 股惯例，对齐原型 sol-up/sol-down） */
export function upDownClass(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return ''
  if (value > 0) return 'text-negative'
  if (value < 0) return 'text-positive'
  return ''
}

/** 大数缩写：3.42 亿 / 1,205 万 / 1,234 */
export function fmtBig(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 1e8) return toMinus(`${(value / 1e8).toFixed(2)} 亿`)
  if (abs >= 1e4) return toMinus(`${(value / 1e4).toFixed(2)} 万`)
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

/** 指标 dl 网格（原型 .sol-market-metrics） */
export function MetricGrid({ items, className }: { items: [string, React.ReactNode][]; className?: string }) {
  if (!items.length) return null
  return (
    <dl
      className={cn(
        'mt-3.5 grid grid-cols-[repeat(auto-fit,minmax(min(112px,100%),1fr))] overflow-hidden rounded-[9px] border border-line',
        className,
      )}
    >
      {items.map(([name, value]) => (
        <div key={name} className="min-w-0 border-r border-line border-r-line bg-soft px-3 py-2.5 last:border-r-0">
          <dt className="mb-0.5 text-[0.81rem] text-muted">{name}</dt>
          <dd className="m-0 overflow-break-anywhere text-[0.98rem] font-bold tnum">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** 数据源标注（klines/intraday 带 data_source: akshare|synthetic） */
export function DataSourceNote({ source, version }: { source?: string; version?: string }) {
  if (!source) return null
  const synthetic = source === 'synthetic'
  return (
    <span
      className="inline-flex items-center gap-1 text-[0.78rem] text-muted"
      title={`行情数据源：${source}${version ? ` · ${version}` : ''}`}
    >
      <Icon name={synthetic ? 'cube' : 'bolt'} size={12} />
      数据源 {synthetic ? '合成数据' : source}
      {version ? ` · ${version}` : ''}
    </span>
  )
}

// ---------- 指标计算（原型 market.js average/exponential/rsi 的通用版） ----------

function sma(values: number[], window: number): (number | null)[] {
  return values.map((_, i) => {
    if (i < window - 1) return null
    let sum = 0
    for (let j = i - window + 1; j <= i; j++) sum += values[j]
    return sum / window
  })
}

function emaSeries(values: number[], window: number): (number | null)[] {
  if (!values.length) return []
  const weight = 2 / (window + 1)
  let last = values[0]
  return values.map((v, i) => {
    if (i === 0) return v
    last = last + weight * (v - last)
    return last
  })
}

function boll(values: number[], window = 20): { mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[] } {
  const mid = sma(values, window)
  const upper: (number | null)[] = []
  const lower: (number | null)[] = []
  values.forEach((_, i) => {
    if (mid[i] == null) {
      upper.push(null)
      lower.push(null)
      return
    }
    let sum = 0
    for (let j = i - window + 1; j <= i; j++) sum += (values[j] - (mid[i] as number)) ** 2
    const sd = Math.sqrt(sum / window)
    upper.push((mid[i] as number) + 2 * sd)
    lower.push((mid[i] as number) - 2 * sd)
  })
  return { mid, upper, lower }
}

function rsiSeries(values: number[], window = 14): (number | null)[] {
  return values.map((_, index) => {
    if (index < window) return null
    let gains = 0
    let losses = 0
    for (let i = index - window + 1; i <= index; i++) {
      const delta = values[i] - values[i - 1]
      gains += Math.max(0, delta)
      losses += Math.max(0, -delta)
    }
    if (gains + losses === 0) return 50
    return (100 * gains) / (gains + losses)
  })
}

function macdSeries(values: number[]): { diff: (number | null)[]; dea: (number | null)[]; macd: (number | null)[] } {
  if (!values.length) return { diff: [], dea: [], macd: [] }
  const fast = emaSeries(values, 12)
  const slow = emaSeries(values, 26)
  const diff = values.map((_, i) => (fast[i] ?? 0) - (slow[i] ?? 0))
  const dea = emaSeries(diff, 9)
  const macd = diff.map((v, i) => 2 * (v - (dea[i] ?? 0)))
  return { diff, dea, macd }
}

function kdjSeries(bars: MarketBar[], window = 9): { k: (number | null)[]; d: (number | null)[]; j: (number | null)[] } {
  const k: (number | null)[] = []
  const d: (number | null)[] = []
  const j: (number | null)[] = []
  let prevK = 50
  let prevD = 50
  bars.forEach((_, i) => {
    const from = Math.max(0, i - window + 1)
    let high = -Infinity
    let low = Infinity
    for (let t = from; t <= i; t++) {
      high = Math.max(high, bars[t].h ?? 0)
      low = Math.min(low, bars[t].l ?? 0)
    }
    const close = bars[i].c ?? 0
    const rsv = high === low ? 50 : ((close - low) / (high - low)) * 100
    const curK = (2 / 3) * prevK + (1 / 3) * rsv
    const curD = (2 / 3) * prevD + (1 / 3) * curK
    k.push(curK)
    d.push(curD)
    j.push(3 * curK - 2 * curD)
    prevK = curK
    prevD = curD
  })
  return { k, d, j }
}

// ---------- 图表 ----------

function axisLabelOf(ts: string, period: Period): string {
  const date = ts.slice(0, 10)
  const time = ts.length > 10 ? ts.slice(11, 16) : ''
  if (period === '月K') return ts.slice(0, 7)
  if (period === '分时' || period.endsWith('分钟')) return time || date.slice(5)
  return date.slice(5).replace('-', '/')
}

function tooltipLabel(ts: string): string {
  return ts.length > 10 ? ts.replace('T', ' ').slice(0, 16) : ts
}

function buildQuoteOption(args: {
  bars: MarketBar[]
  period: Period
  prevClose: number | null
  overlay: Overlay
  volumeMode: '成交量' | '成交额'
  subPanes: SubPane[]
}): EChartsCoreOption {
  const { bars, period, prevClose, overlay, volumeMode, subPanes } = args
  const ink = cssColor('--muted', '#646778')
  const lineColor = cssColor('--line', '#e6e6ef')
  const accent = cssColor('--accent', '#6348ca')
  const up = upColor()
  const down = downColor()
  const overlayColor = '#b58736'
  const overlayColor2 = '#8779af'

  const categories = bars.map((b) => axisLabelOf(b.ts, period))
  const closes = bars.map((b) => b.c ?? 0)
  const intraday = period === '分时'
  const showLastAxisOnly = subPanes.length > 0

  const grids: object[] = [{ left: 64, right: 66, top: 34, height: intraday ? 420 : showLastAxisOnly ? 300 : 420 }]
  const xAxes: object[] = []
  const yAxes: object[] = []
  const baseX = {
    type: 'category',
    data: categories,
    boundaryGap: !intraday,
    axisLine: { lineStyle: { color: lineColor } },
    axisTick: { show: false },
    axisLabel: { show: false, color: ink, fontSize: 11 },
    splitLine: { show: false },
  }
  const makeY = (gridIndex: number, extra: object = {}) => ({
    type: 'value',
    scale: true,
    gridIndex,
    axisLabel: { color: ink, fontSize: 11 },
    splitLine: { lineStyle: { color: lineColor, type: 'dashed' as const } },
    ...extra,
  })

  const subTop = 34 + (showLastAxisOnly ? 300 : 0) + 42
  const subHeight = 74
  const subGap = 34
  xAxes.push({ ...baseX, gridIndex: 0 })
  yAxes.push(makeY(0, intraday ? { splitArea: { show: false } } : {}))

  subPanes.forEach((pane, i) => {
    grids.push({ left: 64, right: 66, top: subTop + i * (subHeight + subGap), height: subHeight })
    xAxes.push({
      ...baseX,
      gridIndex: i + 1,
      axisLabel: { ...baseX.axisLabel, show: i === subPanes.length - 1, interval: 'auto' },
    } as object)
    if (pane === 'RSI') {
      yAxes.push(makeY(i + 1, { min: 0, max: 100 }))
    } else {
      yAxes.push(makeY(i + 1))
    }
  })

  const series: object[] = []
  const upFlags = bars.map((b) => (b.c ?? 0) >= (b.o ?? 0))

  // 主图：分时线 or 蜡烛
  if (intraday) {
    series.push({
      name: '价格',
      type: 'line',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data: closes,
      showSymbol: false,
      lineStyle: { color: accent, width: 1.9 },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0, y: 0, x2: 0, y2: 1,
          colorStops: [
            { offset: 0, color: cssColor('--artifact-border', '#e5dcfa') },
            { offset: 1, color: cssColor('--paper', '#fff') },
          ],
        },
      },
      ...(prevClose != null
        ? {
            markLine: {
              symbol: 'none',
              silent: true,
              lineStyle: { color: ink, width: 1, type: 'dashed' as const },
              data: [{ yAxis: prevClose, label: { formatter: '昨收', fontSize: 10, color: ink } }],
            },
          }
        : {}),
    })
  } else {
    series.push({
      name: 'K线',
      type: 'candlestick',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data: bars.map((b) => [b.o, b.c, b.l, b.h]),
      itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down },
    })
  }

  // 主图指标
  if (overlay === 'MA') {
    series.push({ name: 'MA20', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: sma(closes, 20), showSymbol: false, lineStyle: { color: overlayColor, width: 1.2 } })
  } else if (overlay === 'EMA') {
    series.push({ name: 'EMA20', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: emaSeries(closes, 20), showSymbol: false, lineStyle: { color: overlayColor, width: 1.2 } })
  } else if (overlay === 'BOLL') {
    const b = boll(closes, 20)
    series.push({ name: 'BOLL中轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: b.mid, showSymbol: false, lineStyle: { color: overlayColor, width: 1.2 } })
    series.push({ name: 'BOLL上轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: b.upper, showSymbol: false, lineStyle: { color: overlayColor2, width: 1.2, type: 'dashed' } })
    series.push({ name: 'BOLL下轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: b.lower, showSymbol: false, lineStyle: { color: overlayColor2, width: 1.2, type: 'dashed' } })
  }

  // 副图
  subPanes.forEach((pane, index) => {
    const xi = index + 1
    const yi = index + 1
    if (pane === 'VOL') {
      series.push({
        name: volumeMode,
        type: 'bar',
        xAxisIndex: xi,
        yAxisIndex: yi,
        data: bars.map((b, i) => ({
          value: volumeMode === '成交量' ? b.v : b.a,
          itemStyle: { color: upFlags[i] ? up : down, opacity: 0.72 },
        })),
        barWidth: '62%',
      })
    } else if (pane === 'MACD') {
      const m = macdSeries(closes)
      series.push({
        name: 'MACD',
        type: 'bar',
        xAxisIndex: xi,
        yAxisIndex: yi,
        data: m.macd.map((v) => ({ value: v, itemStyle: { color: (v ?? 0) >= 0 ? up : down } })),
        barWidth: '55%',
      })
      series.push({ name: 'DIFF', type: 'line', xAxisIndex: xi, yAxisIndex: yi, data: m.diff, showSymbol: false, lineStyle: { color: overlayColor, width: 1.2 } })
      series.push({ name: 'DEA', type: 'line', xAxisIndex: xi, yAxisIndex: yi, data: m.dea, showSymbol: false, lineStyle: { color: overlayColor2, width: 1.2 } })
    } else if (pane === 'RSI') {
      series.push({
        name: 'RSI14',
        type: 'line',
        xAxisIndex: xi,
        yAxisIndex: yi,
        data: rsiSeries(closes, 14),
        showSymbol: false,
        lineStyle: { color: accent, width: 1.4 },
        markLine: {
          symbol: 'none',
          silent: true,
          lineStyle: { color: ink, width: 1, type: 'dashed' as const, opacity: 0.6 },
          label: { show: false },
          data: [{ yAxis: 30 }, { yAxis: 70 }],
        },
      })
    } else {
      const kd = kdjSeries(bars, 9)
      series.push({ name: 'K', type: 'line', xAxisIndex: xi, yAxisIndex: yi, data: kd.k, showSymbol: false, lineStyle: { color: overlayColor, width: 1.2 } })
      series.push({ name: 'D', type: 'line', xAxisIndex: xi, yAxisIndex: yi, data: kd.d, showSymbol: false, lineStyle: { color: overlayColor2, width: 1.2 } })
      series.push({ name: 'J', type: 'line', xAxisIndex: xi, yAxisIndex: yi, data: kd.j, showSymbol: false, lineStyle: { color: accent, width: 1.2 } })
    }
  })

  const tooltipFormatter = (raw: unknown): string => {
    const params = Array.isArray(raw) ? raw : [raw]
    const first = params[0] as { dataIndex?: number } | undefined
    const idx = first?.dataIndex ?? 0
    const bar = bars[idx]
    if (!bar) return ''
    const rows: string[] = [`<b>${tooltipLabel(bar.ts)}</b>`]
    rows.push(`开 ${formatPrice(bar.o)}&nbsp; 高 ${formatPrice(bar.h)}`)
    rows.push(`低 ${formatPrice(bar.l)}&nbsp; 收 <b>${formatPrice(bar.c)}</b>`)
    rows.push(`量 ${fmtBig(bar.v)}&nbsp; 额 ${fmtBig(bar.a)}`)
    for (const p of params as { seriesName?: string; value?: unknown; dataIndex?: number }[]) {
      if (!p.seriesName || p.seriesName === 'K线' || p.seriesName === '价格') continue
      const v = Array.isArray(p.value) ? p.value[1] : p.value
      const num = typeof v === 'number' ? v.toFixed(2) : v == null ? '—' : String(v)
      rows.push(`${p.seriesName} ${num}`)
    }
    return rows.join('<br/>')
  }

  return {
    backgroundColor: 'transparent',
    animation: false,
    axisPointer: { link: [{ xAxisIndex: 'all' as const }] },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', label: { backgroundColor: ink, color: '#fff', fontSize: 10 } },
      backgroundColor: cssColor('--paper', '#fff'),
      borderColor: lineColor,
      textStyle: { color: cssColor('--ink', '#212332'), fontSize: 12 },
      formatter: tooltipFormatter,
    },
    grid: grids,
    xAxis: xAxes,
    yAxis: yAxes,
    dataZoom: [
      { type: 'inside', xAxisIndex: xAxes.map((_, i) => i), start: 0, end: 100 },
      {
        type: 'slider',
        xAxisIndex: xAxes.map((_, i) => i),
        bottom: 6,
        height: 16,
        borderColor: lineColor,
        textStyle: { color: ink, fontSize: 10 },
        handleStyle: { color: accent },
      },
    ],
    series,
  }
}

// ---------- 页面 ----------

interface InstrumentListState {
  loading: boolean
  error: unknown
  items: InstrumentsPage['items']
  total: number
  hasMore: boolean
  nextOffset: number | null
}

export default function MarketPage() {
  const navigate = useNavigate()
  const theme = useAppStore((s) => s.theme)
  const seedComposer = useAppStore((s) => s.seedComposer)

  const [marketTab, setMarketTab] = React.useState<(typeof MARKET_TABS)[number]['key']>('all')
  const [queryInput, setQueryInput] = React.useState('')
  const [query, setQuery] = React.useState('')
  const [list, setList] = React.useState<InstrumentListState>({ loading: true, error: null, items: null, total: 0, hasMore: false, nextOffset: null })
  const [selected, setSelected] = React.useState<string | null>(null)

  const [snapshot, setSnapshot] = React.useState<MarketSnapshot | null>(null)
  const [snapLoading, setSnapLoading] = React.useState(false)
  const [snapError, setSnapError] = React.useState<unknown>(null)

  const [period, setPeriod] = React.useState<Period>('日K')
  const [overlay, setOverlay] = React.useState<Overlay>('MA')
  const [volumeMode, setVolumeMode] = React.useState<'成交量' | '成交额'>('成交量')
  const [subPanes, setSubPanes] = React.useState<SubPane[]>(['VOL'])
  const [chart, setChart] = React.useState<{ bars: MarketBar[]; prevClose: number | null; hasMore: boolean; nextBefore: string | null; source?: string; version?: string; loading: boolean; error: unknown }>({
    bars: [], prevClose: null, hasMore: false, nextBefore: null, loading: true, error: null,
  })

  const [contextTab, setContextTab] = React.useState<ContextTab>('盘口')
  const [quote5, setQuote5] = React.useState<{ data: CloseQuote | null; loading: boolean; error: unknown }>({ data: null, loading: false, error: null })
  const [context, setContext] = React.useState<{ data: MarketContextResponse | null; loading: boolean; error: unknown }>({ data: null, loading: false, error: null })

  // 搜索防抖
  React.useEffect(() => {
    const timer = window.setTimeout(() => setQuery(queryInput.trim()), 350)
    return () => window.clearTimeout(timer)
  }, [queryInput])

  // 标的列表
  const loadInstruments = React.useCallback(
    async (offset: number, append: boolean) => {
      setList((s) => ({ ...s, loading: !append, error: null }))
      try {
        const data = await api.get<InstrumentsPage>('/market/instruments', {
          market: marketTab === 'all' ? '' : marketTab,
          q: query || '',
          offset,
          limit: 50,
        })
        const items = Array.isArray(data?.items) ? data.items : []
        setList((s) => ({
          loading: false,
          error: null,
          items: append ? [...(s.items ?? []), ...items] : items,
          total: data?.total ?? items.length,
          hasMore: Boolean(data?.has_more),
          nextOffset: data?.next_offset ?? null,
        }))
      } catch (err) {
        setList((s) => ({ ...s, loading: false, error: err }))
      }
    },
    [marketTab, query],
  )

  React.useEffect(() => {
    void loadInstruments(0, false)
  }, [loadInstruments])

  // 选中项兜底：当前选中不在列表里 → 选第一个
  React.useEffect(() => {
    const items = list.items ?? []
    if (items.length && (!selected || !items.some((i) => i.symbol === selected))) {
      setSelected(items[0].symbol)
    }
  }, [list.items, selected])

  const instrument = (list.items ?? []).find((i) => i.symbol === selected) ?? null
  const instrumentMarket = instrument?.market ?? snapshot?.market ?? 'stock'

  // 快照
  const loadSnapshot = React.useCallback(async () => {
    if (!selected) return
    setSnapLoading(true)
    setSnapError(null)
    try {
      const data = await api.get<MarketSnapshot>('/market/snapshot', { market: instrumentMarket, symbol: selected })
      setSnapshot(data)
    } catch (err) {
      setSnapshot(null)
      setSnapError(err)
    } finally {
      setSnapLoading(false)
    }
  }, [selected, instrumentMarket])

  React.useEffect(() => {
    void loadSnapshot()
  }, [loadSnapshot])

  // K 线 / 分时
  const loadChart = React.useCallback(
    async (periodToLoad: Period) => {
      if (!selected) return
      setChart((s) => ({ ...s, loading: true, error: null }))
      try {
        if (periodToLoad === '分时') {
          const data = await api.get<IntradayResponse>('/market/intraday', { market: instrumentMarket, symbol: selected })
          const bars = Array.isArray(data?.bars) ? data.bars : []
          setChart({ bars, prevClose: data?.prev_close ?? null, hasMore: false, nextBefore: null, source: data?.data_source, version: data?.data_version, loading: false, error: null })
        } else {
          const apiPeriod = PERIOD_API[periodToLoad]
          const data = await api.get<KlinesResponse>('/market/klines', { market: instrumentMarket, symbol: selected, period: apiPeriod, limit: 150 })
          const bars = Array.isArray(data?.bars) ? data.bars : []
          setChart({ bars, prevClose: bars.length > 1 ? bars[bars.length - 2].c ?? null : null, hasMore: Boolean(data?.has_more), nextBefore: data?.next_before ?? null, source: data?.data_source, version: data?.data_version, loading: false, error: null })
        }
      } catch (err) {
        setChart((s) => ({ ...s, loading: false, error: err }))
      }
    },
    [selected, instrumentMarket],
  )

  React.useEffect(() => {
    void loadChart(period)
  }, [loadChart, period])

  // 往前加载历史
  const loadMoreBars = React.useCallback(async () => {
    if (!selected || chart.nextBefore == null) return
    const apiPeriod = PERIOD_API[period]
    if (apiPeriod == null) return
    try {
      const data = await api.get<KlinesResponse>('/market/klines', {
        market: instrumentMarket, symbol: selected, period: apiPeriod, limit: 150, before: chart.nextBefore,
      })
      const older = Array.isArray(data?.bars) ? data.bars : []
      setChart((s) => ({ ...s, bars: [...older, ...s.bars], hasMore: Boolean(data?.has_more), nextBefore: data?.next_before ?? null }))
    } catch {
      // 忽略翻页失败
    }
  }, [selected, chart.nextBefore, period, instrumentMarket])

  // 五档 / 上下文
  React.useEffect(() => {
    if (!selected) return
    if (contextTab === '盘口') {
      let alive = true
      setQuote5((s) => ({ ...s, loading: true, error: null }))
      api.get<CloseQuote>('/market/close-quote', { market: instrumentMarket, symbol: selected })
        .then((data) => alive && setQuote5({ data, loading: false, error: null }))
        .catch((err) => alive && setQuote5({ data: null, loading: false, error: err }))
      return () => {
        alive = false
      }
    }
    let alive = true
    setContext((s) => ({ ...s, loading: true, error: null }))
    api.get<MarketContextResponse>('/market/context', { market: instrumentMarket, symbol: selected })
      .then((data) => alive && setContext({ data, loading: false, error: null }))
      .catch((err) => alive && setContext({ data: null, loading: false, error: err }))
    return () => {
      alive = false
    }
  }, [selected, contextTab, instrumentMarket])

  const toggleSubPane = (pane: SubPane) => {
    setSubPanes((cur) => (cur.includes(pane) ? cur.filter((p) => p !== pane) : [...SUB_PANES.filter((p) => cur.includes(p) || p === pane)]))
  }

  const chartOption = React.useMemo<EChartsCoreOption>(
    () => buildQuoteOption({ bars: chart.bars, period, prevClose: chart.prevClose, overlay, volumeMode, subPanes: SUB_PANES.filter((p) => subPanes.includes(p)) }),
    // theme 进 deps：主题切换时重建 option 重读 CSS 变量色
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chart.bars, chart.prevClose, period, overlay, volumeMode, subPanes, theme],
  )

  const carryToChat = () => {
    const name = snapshot?.name ?? instrument?.name ?? selected ?? ''
    seedComposer(`请分析 ${name}（${selected ?? ''}）的${period}行情，包括量价关系和主要风险。`)
    navigate('/')
  }

  const snapshotItems: [string, React.ReactNode][] = []
  if (snapshot) {
    const isFutures = snapshot.market === 'futures'
    snapshotItems.push(
      ['今开', formatPrice(snapshot.open)],
      ['最高', <span key="h" className="text-negative">{formatPrice(snapshot.high)}</span>],
      ['最低', <span key="l" className="text-positive">{formatPrice(snapshot.low)}</span>],
      ['昨收', formatPrice(snapshot.prev_close)],
      ['成交量', fmtBig(snapshot.volume)],
      ['成交额', fmtBig(snapshot.amount)],
    )
    if (isFutures) {
      snapshotItems.push(['结算价', formatPrice(snapshot.settlement)], ['持仓量', fmtBig(snapshot.open_interest)])
    }
  }

  const [bookView, setBookView] = React.useState<'数量' | '金额'>('数量')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-2">
        <div>
          <h1>Qube 行情</h1>
          <p className="text-muted">跨市场标的与行情分析</p>
        </div>
        <Button variant="primary" onClick={carryToChat}>
          <Icon name="chat" size={15} />
          带入对话
        </Button>
      </header>

      <div className="grid min-h-0 flex-1 gap-3.5 px-4 pb-4 xl:grid-cols-[minmax(208px,247px)_minmax(0,1fr)]">
        {/* 左：标的列表 */}
        <Card className="flex min-h-0 flex-col gap-2.5 p-3">
          <h2 className="px-0.5 pt-0.5">标的</h2>
          <Input
            type="search"
            aria-label="搜索标的"
            placeholder="代码或名称"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-[3px]">
            {MARKET_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                aria-pressed={marketTab === t.key}
                className={cn(
                  'cursor-pointer rounded-[7px] border border-transparent px-2 py-[5px] text-[0.87rem] font-semibold whitespace-nowrap',
                  marketTab === t.key ? 'bg-tint text-accent-strong' : 'text-muted hover:bg-soft',
                )}
                onClick={() => setMarketTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <ListState
              loading={list.loading}
              error={list.error}
              onRetry={() => void loadInstruments(0, false)}
              empty={
                (list.items ?? []).length ? undefined : (
                  <Empty title="找不到匹配的标的" description="换个代码、名称或市场类型试试。" className="py-8" />
                )
              }
            >
              <div className="grid">
                {(list.items ?? []).map((item) => (
                  <button
                    key={item.symbol}
                    type="button"
                    aria-pressed={item.symbol === selected}
                    className={cn(
                      'flex min-h-[52px] w-full cursor-pointer flex-wrap items-center justify-between gap-x-2.5 gap-y-0.5 rounded-[8px] border border-transparent px-1.5 py-2 text-left',
                      item.symbol === selected ? 'border-[var(--artifact-border)] bg-tint' : 'border-t border-line hover:bg-soft first:border-t-0',
                    )}
                    onClick={() => setSelected(item.symbol)}
                  >
                    <span className="min-w-0">
                      <strong className="block truncate text-[0.92rem]">{item.name}</strong>
                      <small className="mt-0.5 block text-muted">{item.trading_code || item.symbol}</small>
                    </span>
                    <Badge tone="outline" className="self-center">{marketLabel(item.market)}</Badge>
                  </button>
                ))}
                {list.hasMore ? (
                  <Button variant="ghost" size="sm" className="mx-auto mt-2" onClick={() => void loadInstruments(list.nextOffset ?? 0, true)}>
                    加载更多（共 {list.total}）
                  </Button>
                ) : null}
              </div>
            </ListState>
          </div>
        </Card>

        {/* 右：详情 */}
        <div className="grid min-h-0 content-start gap-3.5 overflow-auto">
          {/* 快照头部 */}
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[clamp(1.15rem,2vw,1.55rem)]">{snapshot?.name ?? instrument?.name ?? (selected ?? '—')}</h2>
                <span className="mt-0.5 block text-[0.89rem] text-muted tnum">
                  {(selected ?? '—') + (snapshot ? ` · ${marketLabel(snapshot.market)}` : '')}
                  {snapshot?.ts ? ` · ${snapshot.ts.replace('T', ' ').slice(0, 16)}` : ''}
                </span>
              </div>
              <div className="text-right tnum">
                <strong className={cn('text-[clamp(1.25rem,3vw,1.95rem)] leading-tight tracking-[-0.037em]', snapLoading ? 'opacity-50' : '', upDownClass(snapshot?.change))}>
                  {formatPrice(snapshot?.last ?? null)}
                </strong>
                <div className={cn('text-[0.95rem]', upDownClass(snapshot?.change))}>
                  {(snapshot?.change ?? null) != null && snapshot?.change !== 0
                    ? `${snapshot && snapshot.change! > 0 ? '+' : ''}${toMinus((snapshot?.change ?? 0).toFixed(2))}`
                    : '—'}{' '}
                  <span className="text-muted">/</span>{' '}
                  {snapshot?.change_pct != null ? `${snapshot.change_pct! > 0 ? '+' : ''}${toMinus(snapshot.change_pct.toFixed(2))}%` : '—'}
                </div>
              </div>
            </div>
            {snapError ? (
              <Empty title="快照加载失败" description={(snapError as Error)?.message ?? String(snapError)} className="py-4">
                <Button variant="link" onClick={() => void loadSnapshot()}>重试</Button>
              </Empty>
            ) : snapshot ? (
              <MetricGrid items={snapshotItems} />
            ) : (
              <Skeleton className="mt-3.5 h-16 w-full" />
            )}
          </Card>

          <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(0,1fr)_minmax(190px,225px)]">
            {/* 图表卡 */}
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Tabs value={period} onValueChange={(v) => setPeriod(v as Period)}>
                  <TabsList className="gap-[3px]">
                    {PERIODS.map((p) => (
                      <TabsTrigger key={p} value={p} className="px-2 py-[5px] text-[0.87rem]">{p}</TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <div className="flex flex-wrap items-center gap-1.5">
                  {OVERLAYS.map((o) => (
                    <button
                      key={o}
                      type="button"
                      aria-pressed={overlay === o}
                      className={cn(
                        'min-h-[28px] cursor-pointer rounded-lg border px-1.5 py-0.5 text-[0.83rem] font-semibold',
                        overlay === o ? 'border-accent text-accent' : 'border-line text-muted hover:bg-soft',
                      )}
                      onClick={() => setOverlay(o)}
                    >
                      {o === '无' ? '主图指标' : o}
                    </button>
                  ))}
                  <span className="mx-0.5 h-4 w-px bg-line" />
                  {SUB_PANES.map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={subPanes.includes(p)}
                      className={cn(
                        'min-h-[28px] cursor-pointer rounded-lg border px-1.5 py-0.5 text-[0.83rem] font-semibold',
                        subPanes.includes(p) ? 'border-accent text-accent' : 'border-line text-muted hover:bg-soft',
                      )}
                      onClick={() => toggleSubPane(p)}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-1.5">
                <span className="text-[0.83rem] text-muted">
                  {overlay === '无' ? '主图无指标' : `${overlay} 20`}
                  {subPanes.length ? ` · 副图 ${subPanes.join(' / ')}` : ''}
                </span>
                <div className="flex items-center gap-2">
                  {period === '分时' ? null : (
                    <Tabs value={volumeMode} onValueChange={(v) => setVolumeMode(v as '成交量' | '成交额')}>
                      <TabsList className="gap-[3px]">
                        <TabsTrigger value="成交量" className="px-2 py-[3px] text-[0.8rem]">量</TabsTrigger>
                        <TabsTrigger value="成交额" className="px-2 py-[3px] text-[0.8rem]">额</TabsTrigger>
                      </TabsList>
                    </Tabs>
                  )}
                  <DataSourceNote source={chart.source} version={chart.version} />
                </div>
              </div>

              <div className="mt-1.5">
                {chart.loading ? (
                  <Skeleton className="h-[560px] w-full" />
                ) : chart.error ? (
                  <Empty title="图表加载失败" description={(chart.error as Error)?.message ?? String(chart.error)} className="py-16">
                    <Button variant="link" onClick={() => void loadChart(period)}>重试</Button>
                  </Empty>
                ) : chart.bars.length ? (
                  <div className="h-[560px]">
                    <EChart option={chartOption} />
                  </div>
                ) : (
                  <Empty title="暂无行情数据" className="py-16" />
                )}
              </div>
              {chart.hasMore && chart.nextBefore && !chart.loading && !chart.error ? (
                <div className="mt-1 flex justify-center border-t border-line pt-2">
                  <Button variant="ghost" size="sm" onClick={() => void loadMoreBars()}>往前加载更多</Button>
                </div>
              ) : null}
            </Card>

            {/* 右侧：行情明细（盘口/上下文） */}
            <Card className="grid content-start gap-2.5 p-3">
              <h2 className="px-0.5 pt-0.5">行情明细</h2>
              <Tabs value={contextTab} onValueChange={(v) => setContextTab(v as ContextTab)}>
                <TabsList className="gap-[3px]">
                  {CONTEXT_TABS.map((t) => (
                    <TabsTrigger key={t} value={t} className="px-2 py-[5px] text-[0.87rem]">{t}</TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>

              {contextTab === '盘口' ? (
                <div>
                  <div className="mb-1.5 flex gap-1">
                    {(['数量', '金额'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={bookView === m}
                        className={cn(
                          'cursor-pointer rounded-[7px] border border-transparent px-2 py-1 text-[0.8rem] font-semibold',
                          bookView === m ? 'bg-tint text-accent-strong' : 'text-muted hover:bg-soft',
                        )}
                        onClick={() => setBookView(m)}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  {quote5.loading ? (
                    <Skeleton className="h-64 w-full" />
                  ) : quote5.error ? (
                    <Empty title="盘口加载失败" description={(quote5.error as Error)?.message} className="py-6" />
                  ) : (
                    <table className="w-full tnum text-[0.82rem]">
                      <thead>
                        <tr className="text-left text-muted">
                          <th className="py-1 font-semibold">档位</th>
                          <th className="py-1 font-semibold">价格</th>
                          <th className="py-1 text-right font-semibold">{bookView}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(Array.isArray(quote5.data?.asks) ? quote5.data!.asks! : []).slice(0, 5).reverse().map((level, i, arr) => (
                          <tr key={`ask${arr.length - i}`} className="border-t border-line">
                            <td className="py-[5px] text-positive">卖 {arr.length - i}</td>
                            <td className="py-[5px]">{formatPrice(level?.[0])}</td>
                            <td className="py-[5px] text-right">{bookView === '数量' ? fmtBig(level?.[1]) : fmtBig((level?.[0] ?? 0) * (level?.[1] ?? 0))}</td>
                          </tr>
                        ))}
                        {(Array.isArray(quote5.data?.bids) ? quote5.data!.bids! : []).slice(0, 5).map((level, i) => (
                          <tr key={`bid${i}`} className={cn('border-t border-line', i === 0 ? 'border-t-2' : '')}>
                            <td className="py-[5px] text-negative">买 {i + 1}</td>
                            <td className="py-[5px]">{formatPrice(level?.[0])}</td>
                            <td className="py-[5px] text-right">{bookView === '数量' ? fmtBig(level?.[1]) : fmtBig((level?.[0] ?? 0) * (level?.[1] ?? 0))}</td>
                          </tr>
                        ))}
                        {!Array.isArray(quote5.data?.bids) && !Array.isArray(quote5.data?.asks) ? (
                          <tr>
                            <td colSpan={3} className="py-6 text-center text-muted">暂无盘口数据</td>
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : context.loading ? (
                <Skeleton className="h-48 w-full" />
              ) : context.error ? (
                <Empty title="明细加载失败" description={(context.error as Error)?.message} className="py-6" />
              ) : (
                <dl className="text-[0.88rem]">
                  {(() => {
                    const groups = Array.isArray(context.data?.groups) ? context.data!.groups! : []
                    const group = groups.find((g) => g.topic === CONTEXT_TOPIC[contextTab as Exclude<ContextTab, '盘口'>])
                    const items = Array.isArray(group?.items) ? group.items : []
                    if (!items.length) {
                      return <div className="py-6 text-center text-muted">暂无数据{context.data?.partial ? '（部分数据）' : ''}</div>
                    }
                    return items.map((item) => (
                      <div key={item.label} className="border-t border-line px-0.5 py-[7px] leading-relaxed first:border-t-0">
                        <dt className="text-muted">{item.label}</dt>
                        <dd className="m-0 font-semibold">{item.value}</dd>
                      </div>
                    ))
                  })()}
                </dl>
              )}
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
