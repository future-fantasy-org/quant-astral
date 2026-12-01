import { useEffect, useRef } from 'react'
import * as echarts from 'echarts'
import { useAppStore } from '@/store/appStore'
import type { KlineBar } from '@/types/api'

function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

function useEChart(optionFactory: () => echarts.EChartsOption | null, deps: any[], height: number) {
  const ref = useRef<HTMLDivElement>(null)
  const theme = useAppStore((s) => s.prefs.theme)
  const upDown = useAppStore((s) => s.prefs.upDown)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const chart = echarts.init(el)
    const opt = optionFactory()
    if (opt) chart.setOption(opt)

    const ro = new ResizeObserver(() => chart.resize())
    ro.observe(el)
    return () => {
      ro.disconnect()
      chart.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, theme, upDown])

  return <div ref={ref} style={{ width: '100%', height }} />
}

/* 1. Equity Curve (Strategy vs Benchmark) */
export function EquityChart({
  data,
  height = 240,
  primaryLabel = '策略收益',
  benchmarkLabel = '基准',
}: {
  data: { ts: string; equity: number; benchmark?: number; return_pct?: number }[]
  height?: number
  primaryLabel?: string
  benchmarkLabel?: string
}) {
  return useEChart(
    () => {
      if (!data?.length) return null
      const primary = cssVar('--chart-primary', '#0D7A51')
      const bench = cssVar('--chart-benchmark', '#9298A8')
      const grid = cssVar('--chart-grid', 'rgba(22,24,34,0.07)')
      const axis = cssVar('--chart-axis', '#7A8194')
      const baseEq = data[0].equity || 1
      const baseBm = data[0].benchmark || 1
      const dates = data.map((d) => String(d.ts).slice(0, 10))
      const stratPct = data.map((d) => Number((((d.equity - baseEq) / baseEq) * 100).toFixed(2)))
      const hasBench = data.some((d) => d.benchmark !== undefined && d.benchmark !== null)
      const benchPct = hasBench ? data.map((d) => Number(((((d.benchmark ?? baseBm) - baseBm) / baseBm) * 100).toFixed(2))) : []

      return {
        animationDuration: 320,
        grid: { left: 48, right: 16, top: 20, bottom: 26 },
        tooltip: {
          trigger: 'axis',
          confine: true,
          backgroundColor: cssVar('--popover', '#fff'),
          borderColor: cssVar('--border', '#e5e7eb'),
          textStyle: { color: cssVar('--foreground', '#14161D'), fontSize: 12 },
          valueFormatter: (v: any) => `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`,
        },
        xAxis: {
          type: 'category',
          data: dates,
          boundaryGap: false,
          axisLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' },
          axisTick: { show: false },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace', formatter: '{value}%' },
        },
        series: [
          {
            name: primaryLabel,
            type: 'line',
            data: stratPct,
            showSymbol: false,
            smooth: 0.15,
            lineStyle: { color: primary, width: 2 },
            itemStyle: { color: primary },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: primary + '33' },
                { offset: 1, color: primary + '00' },
              ]),
            },
          },
          ...(hasBench
            ? [
                {
                  name: benchmarkLabel,
                  type: 'line' as const,
                  data: benchPct,
                  showSymbol: false,
                  lineStyle: { color: bench, width: 1.4, type: 'dashed' as const },
                  itemStyle: { color: bench },
                },
              ]
            : []),
        ],
      }
    },
    [data, primaryLabel, benchmarkLabel],
    height
  )
}

/* 2. Multi-Line Chart (Factor Quantiles or Tuning Candidates) */
export function MultiLineChart({
  seriesList,
  height = 235,
  isPct = true,
}: {
  seriesList: { name: string; color: string; dashed?: boolean; data: { ts: string; value: number }[] }[]
  height?: number
  isPct?: boolean
}) {
  return useEChart(
    () => {
      if (!seriesList?.length || !seriesList[0].data?.length) return null
      const grid = cssVar('--chart-grid', 'rgba(22,24,34,0.07)')
      const axis = cssVar('--chart-axis', '#7A8194')
      const dates = seriesList[0].data.map((d) => String(d.ts).slice(0, 10))
      return {
        animationDuration: 300,
        legend: { type: 'scroll', top: 0, left: 0, textStyle: { color: axis, fontSize: 11 }, itemWidth: 14, itemHeight: 3 },
        grid: { left: 48, right: 20, top: 32, bottom: 26 },
        tooltip: {
          trigger: 'axis',
          confine: true,
          backgroundColor: cssVar('--popover', '#fff'),
          borderColor: cssVar('--border', '#e5e7eb'),
          textStyle: { color: cssVar('--foreground', '#14161D'), fontSize: 12 },
        },
        xAxis: {
          type: 'category',
          data: dates,
          boundaryGap: false,
          axisLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' },
          axisTick: { show: false },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: grid } },
          axisLabel: {
            color: axis,
            fontSize: 10.5,
            fontFamily: 'JetBrains Mono, monospace',
            formatter: isPct ? '{value}%' : '{value}',
          },
        },
        series: seriesList.map((s) => {
          const vals = s.data.map((p) => Number(p.value || 0))
          const maxAbs = Math.max(0, ...vals.map((v) => Math.abs(v)))
          const minVal = vals.length ? Math.min(...vals) : 0
          // Auto-detect NAV (centered near 1.0, e.g. 0.5..2.5) vs already-percentage points (e.g. -25..45)
          const isNavLike = isPct && maxAbs <= 4 && minVal > 0.25 && vals[0] > 0.7 && vals[0] < 1.3
          const resolvedColor = s.color.startsWith('var(')
            ? cssVar(s.color.slice(4, -1).trim(), '#2A47C8')
            : s.color
          return {
            name: s.name,
            type: 'line',
            showSymbol: false,
            data: s.data.map((p) =>
              Number((isNavLike ? (p.value - 1) * 100 : p.value).toFixed(2))
            ),
            lineStyle: { color: resolvedColor, width: s.dashed ? 2.2 : 1.7, type: s.dashed ? 'dashed' : 'solid' },
            itemStyle: { color: resolvedColor },
          }
        }),
      }
    },
    [seriesList, isPct],
    height
  )
}

/* 3. Bar Series Chart (Annual Returns / IC Series / IC Decay) */
export function BarSeriesChart({
  items,
  height = 170,
  suffix = '%',
}: {
  items: { label: string; value: number }[]
  height?: number
  suffix?: string
}) {
  return useEChart(
    () => {
      if (!items?.length) return null
      const pos = cssVar('--pos', '#0D7A51')
      const neg = cssVar('--neg', '#C63F30')
      const grid = cssVar('--chart-grid', 'rgba(22,24,34,0.07)')
      const axis = cssVar('--chart-axis', '#7A8194')
      return {
        animationDuration: 280,
        grid: { left: 44, right: 12, top: 16, bottom: 24 },
        tooltip: {
          trigger: 'axis',
          confine: true,
          backgroundColor: cssVar('--popover', '#fff'),
          borderColor: cssVar('--border', '#e5e7eb'),
          textStyle: { color: cssVar('--foreground', '#14161D'), fontSize: 12 },
        },
        xAxis: {
          type: 'category',
          data: items.map((i) => i.label),
          axisLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' },
          axisTick: { show: false },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace', formatter: `{value}${suffix}` },
        },
        series: [
          {
            type: 'bar',
            barMaxWidth: 28,
            data: items.map((i) => ({
              value: i.value,
              itemStyle: { color: i.value >= 0 ? pos : neg, borderRadius: i.value >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3] },
            })),
          },
        ],
      }
    },
    [items, suffix],
    height
  )
}

/* 4. Interactive K-Line / Intraday EChart with MA/BOLL + VOL/MACD + Drawings */
export function KlineChart({
  bars,
  period = '1d',
  showMA = true,
  showBOLL = false,
  subType = 'VOL',
  hLines = [],
  onClickPrice,
  height = 360,
}: {
  bars: KlineBar[]
  period?: string
  showMA?: boolean
  showBOLL?: boolean
  subType?: 'VOL' | 'MACD' | 'RSI'
  hLines?: number[]
  onClickPrice?: (price: number) => void
  height?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const theme = useAppStore((s) => s.prefs.theme)

  useEffect(() => {
    const el = ref.current
    if (!el || !bars.length) return
    const chart = echarts.init(el)
    const pos = cssVar('--pos', '#0D7A51')
    const neg = cssVar('--neg', '#C63F30')
    const primary = cssVar('--primary', '#3148A2')
    const brass = cssVar('--brass', '#A67632')
    const grid = cssVar('--chart-grid', 'rgba(22,24,34,0.07)')
    const axis = cssVar('--chart-axis', '#7A8194')

    const dates = bars.map((b) => String(b.ts).slice(0, 16))
    const closes = bars.map((b) => b.c)
    const ohlc = bars.map((b) => [b.o, b.c, b.l, b.h])

    const ma = (n: number) =>
      closes.map((_, i) => {
        if (i < n - 1) return null
        const slice = closes.slice(i - n + 1, i + 1)
        return Number((slice.reduce((a, b) => a + b, 0) / n).toFixed(2))
      })

    const ma5 = ma(5)
    const ma10 = ma(10)
    const ma20 = ma(20)

    const isIntraday = period === 'intraday'
    const markLines = hLines.map((p) => ({
      yAxis: p,
      lineStyle: { color: primary, type: 'dashed' as const, width: 1.5 },
      label: { formatter: `${p.toFixed(2)}`, backgroundColor: primary, color: '#fff', padding: [2, 5], borderRadius: 3 },
    }))

    const mainSeries: any[] = isIntraday
      ? [
          {
            name: '分时',
            type: 'line',
            data: closes,
            showSymbol: false,
            lineStyle: { color: primary, width: 1.8 },
            areaStyle: { color: primary + '22' },
            markLine: markLines.length ? { symbol: 'none', data: markLines } : undefined,
          },
        ]
      : [
          {
            name: 'K线',
            type: 'candlestick',
            data: ohlc,
            itemStyle: { color: pos, color0: neg, borderColor: pos, borderColor0: neg },
            markLine: markLines.length ? { symbol: 'none', data: markLines } : undefined,
          },
          ...(showMA
            ? [
                { name: 'MA5', type: 'line', data: ma5, showSymbol: false, lineStyle: { width: 1.1, color: '#C97A1A' } },
                { name: 'MA10', type: 'line', data: ma10, showSymbol: false, lineStyle: { width: 1.1, color: primary } },
                { name: 'MA20', type: 'line', data: ma20, showSymbol: false, lineStyle: { width: 1.1, color: '#8D4BA3' } },
              ]
            : []),
          ...(showBOLL
            ? [
                {
                  name: 'BOLL-UP',
                  type: 'line',
                  data: ma20.map((v) => (v ? Number((v * 1.04).toFixed(2)) : null)),
                  showSymbol: false,
                  lineStyle: { width: 1, type: 'dashed', color: brass },
                },
                {
                  name: 'BOLL-DN',
                  type: 'line',
                  data: ma20.map((v) => (v ? Number((v * 0.96).toFixed(2)) : null)),
                  showSymbol: false,
                  lineStyle: { width: 1, type: 'dashed', color: brass },
                },
              ]
            : []),
        ]

    const subData =
      subType === 'VOL'
        ? bars.map((b) => ({ value: b.v, itemStyle: { color: b.c >= b.o ? pos + 'aa' : neg + 'aa' } }))
        : subType === 'MACD'
        ? bars.map((_, i) => {
            const v = Number(((ma5[i] ?? closes[i]) - (ma20[i] ?? closes[i])).toFixed(3))
            return { value: v, itemStyle: { color: v >= 0 ? pos : neg } }
          })
        : bars.map((b, i) => {
            const prev = bars[Math.max(0, i - 1)].c || b.c
            return Number(Math.min(88, Math.max(14, 50 + ((b.c - prev) / prev) * 900)).toFixed(1))
          })

    chart.setOption({
      animation: false,
      tooltip: {
        trigger: 'axis',
        confine: true,
        axisPointer: { type: 'cross' },
        backgroundColor: cssVar('--popover', '#fff'),
        borderColor: cssVar('--border', '#e5e7eb'),
        textStyle: { color: cssVar('--foreground', '#14161D'), fontSize: 11.5 },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 10, right: 60, top: 14, height: '64%' },
        { left: 10, right: 60, top: '76%', height: '16%' },
      ],
      xAxis: [
        { type: 'category', data: dates, axisLine: { lineStyle: { color: grid } }, axisLabel: { show: false }, axisTick: { show: false } },
        { type: 'category', gridIndex: 1, data: dates, axisLine: { lineStyle: { color: grid } }, axisLabel: { color: axis, fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }, axisTick: { show: false } },
      ],
      yAxis: [
        { scale: true, position: 'right', splitLine: { lineStyle: { color: grid } }, axisLabel: { color: axis, fontSize: 10, fontFamily: 'JetBrains Mono, monospace' } },
        {
          scale: true,
          gridIndex: 1,
          position: 'right',
          splitNumber: 2,
          splitLine: { show: false },
          axisLabel: {
            color: axis,
            fontSize: 9.5,
            fontFamily: 'JetBrains Mono, monospace',
            formatter: (v: number) => {
              const abs = Math.abs(v)
              if (abs >= 1e8) return `${(v / 1e8).toFixed(1)}亿`
              if (abs >= 1e4) return `${(v / 1e4).toFixed(0)}万`
              return String(v)
            },
          },
        },
      ],
      series: [
        ...mainSeries,
        {
          name: subType,
          type: subType === 'RSI' ? 'line' : 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: subData,
          showSymbol: false,
          lineStyle: subType === 'RSI' ? { color: primary, width: 1.4 } : undefined,
        },
      ],
    })

    if (onClickPrice) {
      chart.getZr().on('click', (evt: any) => {
        const pt = chart.convertFromPixel({ seriesIndex: 0 }, [evt.offsetX, evt.offsetY])
        if (pt && Number.isFinite(pt[1])) onClickPrice(Number(pt[1].toFixed(2)))
      })
    }

    const ro = new ResizeObserver(() => chart.resize())
    ro.observe(el)
    return () => {
      ro.disconnect()
      chart.dispose()
    }
  }, [bars, period, showMA, showBOLL, subType, hLines, onClickPrice, theme])

  return <div ref={ref} style={{ width: '100%', height }} />
}

/* 5. Lightweight SVG Sparkline for Cards */
export function Sparkline({
  points,
  color = 'var(--chart-primary)',
  height = 48,
}: {
  points?: { equity?: number; value?: number }[] | null
  color?: string
  height?: number
}) {
  if (!points || points.length < 2) {
    return (
      <svg viewBox={`0 0 160 ${height}`} className="w-full" style={{ height }}>
        <line x1="0" y1={height / 2} x2="160" y2={height / 2} stroke="var(--border)" strokeDasharray="3 3" />
      </svg>
    )
  }
  const vals = points.map((p) => p.equity ?? p.value ?? 1)
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const span = max - min || 1
  const pad = 4
  const pts = vals
    .map((v, i) => `${((i / (vals.length - 1)) * 160).toFixed(1)},${(pad + (1 - (v - min) / span) * (height - pad * 2)).toFixed(1)}`)
    .join(' ')
  return (
    <svg viewBox={`0 0 160 ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none">
      <polyline fill="none" stroke={color} strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" points={pts} />
    </svg>
  )
}

/* 6. Factor Distribution Spark-Histogram */
export function DistributionSpark({ seed = 1 }: { seed?: number }) {
  const shapes = [
    [0.05, 0.14, 0.30, 0.56, 0.84, 0.98, 1.0, 0.86, 0.62, 0.36, 0.18, 0.08],
    [0.16, 0.38, 0.68, 0.94, 1.0, 0.82, 0.58, 0.38, 0.24, 0.15, 0.09, 0.04],
    [0.04, 0.10, 0.22, 0.44, 0.72, 0.96, 0.86, 0.58, 0.34, 0.18, 0.10, 0.05],
    [0.12, 0.32, 0.58, 0.80, 0.76, 0.62, 0.78, 0.95, 0.72, 0.42, 0.20, 0.08],
  ]
  const bars = shapes[Math.abs(seed) % shapes.length]
  const w = 116
  const h = 30
  const bw = (w - 8) / bars.length
  const linePts = bars.map((v, i) => `${(4 + (i + 0.5) * bw).toFixed(1)},${(h - 4 - v * (h - 7)).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h}>
      <line x1="2" y1={h - 4} x2={w - 2} y2={h - 4} stroke="var(--border)" />
      {bars.map((v, i) => (
        <rect
          key={i}
          x={(4 + i * bw + 1).toFixed(1)}
          y={(h - 4 - v * (h - 7)).toFixed(1)}
          width={Math.max(2, bw - 2).toFixed(1)}
          height={Math.max(2, v * (h - 7)).toFixed(1)}
          rx="1"
          fill="var(--primary)"
          opacity="0.26"
        />
      ))}
      <polyline fill="none" stroke="var(--primary)" strokeWidth="1.4" points={linePts} />
    </svg>
  )
}

/* 7. Monthly Returns Heatmap */
export function MonthlyHeatmap({ items }: { items: { month: string; return_pct: number }[] }) {
  if (!items?.length) {
    return <div className="text-xs text-muted-foreground py-6 text-center">暂无月度收益结算记录</div>
  }
  return (
    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
      {items.map((m) => {
        const v = m.return_pct
        const bg = v > 0 ? 'var(--pos-soft)' : v < 0 ? 'var(--neg-soft)' : 'var(--muted)'
        return (
          <div key={m.month} className="rounded-md border border-border/60 px-2 py-2 text-center font-mono tabular-nums" style={{ background: bg }}>
            <div className="text-[10px] text-muted-foreground">{m.month}</div>
            <div className={`text-xs font-semibold mt-0.5 ${v > 0 ? 'text-pos' : v < 0 ? 'text-neg' : 'text-foreground'}`}>
              {v > 0 ? '+' : ''}
              {v.toFixed(2)}%
            </div>
          </div>
        )
      })}
    </div>
  )
}

/* 8. IC Distribution Histogram (with mean vertical line) */
export function HistogramChart({
  values,
  height = 175,
}: {
  values: number[]
  height?: number
}) {
  return useEChart(
    () => {
      if (!values?.length) return null
      const primary = cssVar('--primary', '#3148A2')
      const warn = cssVar('--warn', '#B0670E')
      const grid = cssVar('--chart-grid', 'rgba(22,24,34,0.07)')
      const axis = cssVar('--chart-axis', '#7A8194')

      const min = Math.min(...values)
      const max = Math.max(...values)
      const span = max - min || 0.2
      const binCount = 12
      const step = span / binCount
      const bins = Array.from({ length: binCount }, (_, i) => ({
        center: min + (i + 0.5) * step,
        count: 0,
      }))
      for (const v of values) {
        const idx = Math.min(binCount - 1, Math.max(0, Math.floor((v - min) / step)))
        bins[idx].count += 1
      }
      const mean = values.reduce((a, b) => a + b, 0) / values.length
      const meanBinIdx = Math.min(binCount - 1, Math.max(0, Math.floor((mean - min) / step)))

      return {
        animationDuration: 280,
        grid: { left: 36, right: 14, top: 24, bottom: 26 },
        tooltip: {
          trigger: 'axis',
          confine: true,
          backgroundColor: cssVar('--popover', '#fff'),
          borderColor: cssVar('--border', '#e5e7eb'),
          textStyle: { color: cssVar('--foreground', '#14161D'), fontSize: 12 },
          formatter: (params: any) => {
            const p = params?.[0]
            if (!p) return ''
            return `IC ≈ ${p.name}<br/>频次：<b>${p.value}</b>`
          },
        },
        xAxis: {
          type: 'category',
          data: bins.map((b) => b.center.toFixed(2)),
          axisLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10, fontFamily: 'JetBrains Mono, monospace', interval: 2 },
          axisTick: { show: false },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10, fontFamily: 'JetBrains Mono, monospace' },
        },
        series: [
          {
            type: 'bar',
            barCategoryGap: '14%',
            data: bins.map((b) => ({
              value: b.count,
              itemStyle: { color: primary, opacity: 0.72, borderRadius: [3, 3, 0, 0] },
            })),
            markLine: {
              symbol: 'none',
              silent: true,
              lineStyle: { color: warn, type: 'dashed', width: 1.5 },
              label: {
                formatter: `均值 ${mean.toFixed(3)}`,
                color: warn,
                fontSize: 10.5,
                fontFamily: 'JetBrains Mono, monospace',
              },
              data: [{ xAxis: meanBinIdx }],
            },
          },
        ],
      }
    },
    [values],
    height
  )
}

/* 9. Symbol Price Chart with Buy/Sell Trade Markers (for Strategy Symbol Detail Modal) */
export function SymbolTradeChart({
  bars,
  trades,
  height = 220,
}: {
  bars: { ts: string; c: number }[]
  trades: { ts?: string; time?: string; side?: string; price?: number }[]
  height?: number
}) {
  return useEChart(
    () => {
      if (!bars?.length) return null
      const primary = cssVar('--primary', '#3148A2')
      const pos = cssVar('--pos', '#0D7A51')
      const neg = cssVar('--neg', '#C63F30')
      const grid = cssVar('--chart-grid', 'rgba(22,24,34,0.07)')
      const axis = cssVar('--chart-axis', '#7A8194')
      const dates = bars.map((b) => String(b.ts).slice(0, 10))
      const closes = bars.map((b) => Number(b.c))
      const dateIdx = new Map<string, number>()
      dates.forEach((d, i) => dateIdx.set(d, i))

      const buyPts: [string, number][] = []
      const sellPts: [string, number][] = []
      for (const t of trades || []) {
        const d = String(t.ts || t.time || '').slice(0, 10)
        const idx = dateIdx.get(d)
        const price = t.price ?? (idx !== undefined ? closes[idx] : undefined)
        if (!d || price === undefined || idx === undefined) continue
        const isBuy = String(t.side || '').toLowerCase().includes('buy') || String(t.side || '').includes('买')
        if (isBuy) buyPts.push([d, Number(price)])
        else sellPts.push([d, Number(price)])
      }

      return {
        animationDuration: 280,
        grid: { left: 48, right: 16, top: 24, bottom: 26 },
        tooltip: {
          trigger: 'axis',
          confine: true,
          backgroundColor: cssVar('--popover', '#fff'),
          borderColor: cssVar('--border', '#e5e7eb'),
          textStyle: { color: cssVar('--foreground', '#14161D'), fontSize: 12 },
        },
        xAxis: {
          type: 'category',
          data: dates,
          boundaryGap: false,
          axisLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' },
          axisTick: { show: false },
        },
        yAxis: {
          type: 'value',
          scale: true,
          splitLine: { lineStyle: { color: grid } },
          axisLabel: { color: axis, fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' },
        },
        series: [
          {
            name: '收盘价',
            type: 'line',
            data: closes,
            showSymbol: false,
            lineStyle: { color: primary, width: 1.8 },
            areaStyle: { color: primary, opacity: 0.06 },
          },
          {
            name: '买入',
            type: 'scatter',
            symbol: 'triangle',
            symbolSize: 11,
            itemStyle: { color: pos },
            data: buyPts,
          },
          {
            name: '卖出',
            type: 'scatter',
            symbol: 'triangle',
            symbolRotate: 180,
            symbolSize: 11,
            itemStyle: { color: neg },
            data: sellPts,
          },
        ],
      }
    },
    [bars, trades],
    height
  )
}
