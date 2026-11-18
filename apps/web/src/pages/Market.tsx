import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MessageSquarePlus, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import type { CloseQuote, IntradayBar, KlineBar, KlinesResult, MarketContext, MarketInstrument, MarketSnapshot, Page } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { Chart, chartColors } from '@/components/Chart'
import { fmtInt, fmtMoney, fmtNum } from '@/lib/format'

type Period = 'intraday' | '1m' | '5m' | '15m' | '60m' | '1d' | '1w' | '1M'
type MainIndicator = 'none' | 'ma' | 'ema' | 'boll'
type SubIndicator = 'vol' | 'macd' | 'rsi' | 'kdj'

const PERIODS: { value: Period; label: string }[] = [
  { value: 'intraday', label: '分时' },
  { value: '1m', label: '1分' },
  { value: '5m', label: '5分' },
  { value: '15m', label: '15分' },
  { value: '60m', label: '60分' },
  { value: '1d', label: '日K' },
  { value: '1w', label: '周K' },
  { value: '1M', label: '月K' },
]

const CONTEXT_TABS: { key: NonNullable<MarketContext['groups'][number]['topic']>; label: string }[] = [
  { key: 'risk', label: '风险' },
  { key: 'events', label: '事件' },
  { key: 'flows', label: '资金' },
  { key: 'positions', label: '持仓' },
]

function sma(data: number[], n: number): (number | null)[] {
  const out: (number | null)[] = []
  let sum = 0
  for (let i = 0; i < data.length; i++) {
    sum += data[i]
    if (i >= n) sum -= data[i - n]
    out.push(i >= n - 1 ? +(sum / n).toFixed(3) : null)
  }
  return out
}

function emaSeries(data: number[], n: number): (number | null)[] {
  const k = 2 / (n + 1)
  const out: (number | null)[] = []
  let prev: number | null = null
  for (const v of data) {
    prev = prev == null ? v : v * k + prev * (1 - k)
    out.push(prev == null ? null : +prev.toFixed(3))
  }
  return out
}

export default function MarketPage() {
  const navigate = useNavigate()
  const [market, setMarket] = useState<'stock' | 'futures'>('stock')
  const [assetType, setAssetType] = useState<'stock' | 'etf'>('stock')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [instruments, setInstruments] = useState<MarketInstrument[] | null>(null)
  const [listError, setListError] = useState<unknown>(null)
  const [selected, setSelected] = useState<MarketInstrument | null>(null)
  const [snapshot, setSnapshot] = useState<MarketSnapshot | null>(null)
  const [period, setPeriod] = useState<Period>('1d')
  const [bars, setBars] = useState<IntradayBar[] | KlineBar[] | null>(null)
  const [chartError, setChartError] = useState<unknown>(null)
  const [mainInd, setMainInd] = useState<MainIndicator>('ma')
  const [subInd, setSubInd] = useState<SubIndicator>('vol')
  const [showAmount, setShowAmount] = useState(false)
  const [quote, setQuote] = useState<CloseQuote | null>(null)
  const [context, setContext] = useState<MarketContext | null>(null)
  const [contextTab, setContextTab] = useState<'risk' | 'events' | 'flows' | 'positions'>('risk')

  useEffect(() => {
    const t = setTimeout(() => setSearch(q), 250)
    return () => clearTimeout(t)
  }, [q])

  const loadInstruments = useCallback(async () => {
    setListError(null)
    setInstruments(null)
    try {
      const p = await api.get<Page<MarketInstrument>>('/market/instruments', {
        market,
        asset_type: market === 'stock' ? assetType : undefined,
        offset: 0,
        limit: 50,
        q: search || undefined,
      })
      setInstruments(p.items)
      setSelected((cur) => (cur && p.items.some((i) => i.symbol === cur.symbol) ? cur : p.items[0] ?? null))
    } catch (e) {
      setListError(e)
    }
  }, [market, assetType, search])

  useEffect(() => {
    void loadInstruments()
  }, [loadInstruments])

  // 快照轮询
  useEffect(() => {
    if (!selected) return
    const load = () =>
      api
        .get<MarketSnapshot>('/market/snapshot', { market, symbol: selected.symbol })
        .then(setSnapshot)
        .catch(() => undefined)
    void load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [selected, market])

  // K线/分时
  useEffect(() => {
    if (!selected) return
    setBars(null)
    setChartError(null)
    const load = async () => {
      try {
        if (period === 'intraday') {
          const r = await api.get<{ bars: IntradayBar[] }>('/market/intraday', { market, symbol: selected.symbol })
          setBars(r.bars)
        } else {
          const r = await api.get<KlinesResult>('/market/klines', { market, symbol: selected.symbol, period, limit: 250 })
          setBars(r.bars)
        }
      } catch (e) {
        setChartError(e)
      }
    }
    void load()
  }, [selected, period, market])

  useEffect(() => {
    if (!selected) return
    api.get<CloseQuote>('/market/close-quote', { market, symbol: selected.symbol }).then(setQuote).catch(() => setQuote(null))
    api.get<MarketContext>('/market/context', { market, symbol: selected.symbol }).then(setContext).catch(() => setContext(null))
  }, [selected, market])

  const up = (snapshot?.change ?? 0) >= 0

  const chartOption = useMemo(() => {
    if (!bars?.length) return null
    const closes = bars.map((b) => b.c)
    const xs = bars.map((b) => (period === 'intraday' ? b.ts.slice(11, 16) : b.ts.slice(0, 10)))
    const mainSeries: any[] = []
    const volSeries: any[] = []
    const subSeries: any[] = []

    if (period === 'intraday') {
      mainSeries.push({ name: '价格', type: 'line', data: closes, showSymbol: false, lineStyle: { width: 1.5, color: chartColors.accent }, itemStyle: { color: chartColors.accent }, areaStyle: { opacity: 0.08 } })
      volSeries.push({ name: showAmount ? '成交额' : '成交量', type: 'bar', data: bars.map((b) => (showAmount ? b.a : b.v)), itemStyle: { color: '#8b9c46', opacity: 0.7 } })
    } else {
      mainSeries.push({
        name: 'K线',
        type: 'candlestick',
        data: bars.map((b) => [b.o, b.c, b.l, b.h]),
        itemStyle: { color: '#c76b95', color0: '#2f9e8f', borderColor: '#c76b95', borderColor0: '#2f9e8f' },
      })
      if (mainInd === 'ma') {
        for (const n of [5, 10, 20]) mainSeries.push({ name: `MA${n}`, type: 'line', data: sma(closes, n), showSymbol: false, lineStyle: { width: 1 } })
      } else if (mainInd === 'ema') {
        for (const n of [5, 10, 20]) mainSeries.push({ name: `EMA${n}`, type: 'line', data: emaSeries(closes, n), showSymbol: false, lineStyle: { width: 1 } })
      } else if (mainInd === 'boll') {
        const mid = sma(closes, 20)
        const std = closes.map((_, i) => {
          if (i < 19) return null
          const win = closes.slice(i - 19, i + 1)
          const m = win.reduce((a, b) => a + b, 0) / 20
          return Math.sqrt(win.reduce((a, b) => a + (b - m) ** 2, 0) / 20)
        })
        mainSeries.push({ name: 'BOLL中轨', type: 'line', data: mid, showSymbol: false, lineStyle: { width: 1 } })
        mainSeries.push({ name: 'BOLL上轨', type: 'line', data: mid.map((m, i) => (m != null && std[i] != null ? +(m + 2 * std[i]!).toFixed(3) : null)), showSymbol: false, lineStyle: { width: 1 } })
        mainSeries.push({ name: 'BOLL下轨', type: 'line', data: mid.map((m, i) => (m != null && std[i] != null ? +(m - 2 * std[i]!).toFixed(3) : null)), showSymbol: false, lineStyle: { width: 1 } })
      }
      volSeries.push({ name: showAmount ? '成交额' : '成交量', type: 'bar', data: bars.map((b) => (showAmount ? b.a : b.v)), itemStyle: { color: '#8b9c46', opacity: 0.7 } })
    }

    if (subInd === 'macd') {
      const e12 = emaSeries(closes, 12).map((v) => v ?? closes[0])
      const e26 = emaSeries(closes, 26).map((v) => v ?? closes[0])
      const dif = closes.map((_, i) => e12[i] - e26[i])
      const dea = emaSeries(dif, 9).map((v) => v ?? dif[0])
      subSeries.push(
        { name: 'DIF', type: 'line', data: dif.map((v) => +v.toFixed(4)), showSymbol: false, lineStyle: { width: 1 } },
        { name: 'DEA', type: 'line', data: dea.map((v) => +v.toFixed(4)), showSymbol: false, lineStyle: { width: 1 } },
        { name: 'MACD', type: 'bar', data: dif.map((d, i) => +((d - dea[i]) * 2).toFixed(4)) },
      )
    } else if (subInd === 'rsi') {
      const n = 14
      const rsi = closes.map((_, i) => {
        if (i < n) return null
        let gain = 0
        let loss = 0
        for (let j = i - n + 1; j <= i; j++) {
          const d = closes[j] - closes[j - 1]
          if (d >= 0) gain += d
          else loss -= d
        }
        return loss === 0 ? 100 : +(100 - 100 / (1 + gain / loss)).toFixed(2)
      })
      subSeries.push({ name: `RSI${n}`, type: 'line', data: rsi, showSymbol: false, lineStyle: { width: 1.2, color: '#c76b95' } })
    } else if (subInd === 'kdj') {
      const n = 9
      const k: (number | null)[] = []
      const d: (number | null)[] = []
      let pk = 50
      let pd = 50
      bars.forEach((b, i) => {
        const win = bars.slice(Math.max(0, i - n + 1), i + 1)
        const hn = Math.max(...win.map((w) => w.h))
        const ln = Math.min(...win.map((w) => w.l))
        const rsv = hn === ln ? 50 : ((b.c - ln) / (hn - ln)) * 100
        pk = (2 / 3) * pk + (1 / 3) * rsv
        pd = (2 / 3) * pd + (1 / 3) * pk
        k.push(+pk.toFixed(2))
        d.push(+pd.toFixed(2))
      })
      subSeries.push(
        { name: 'K', type: 'line', data: k, showSymbol: false, lineStyle: { width: 1 } },
        { name: 'D', type: 'line', data: d, showSymbol: false, lineStyle: { width: 1 } },
        { name: 'J', type: 'line', data: k.map((kv, i) => (kv == null ? null : +(3 * kv - 2 * (d[i] ?? 0)).toFixed(2))), showSymbol: false, lineStyle: { width: 1 } },
      )
    }

    const hasSub = subInd === 'macd' || subInd === 'rsi' || subInd === 'kdj' || volSeries.length > 0
    return {
      animation: false,
      grid: [
        { left: 8, right: 12, top: 28, bottom: hasSub ? '56%' : 44, containLabel: true },
        ...(hasSub ? [{ left: 8, right: 12, top: '74%', height: 40, containLabel: true }] : []),
      ],
      axisPointer: { link: [{ xAxisIndex: 'all' as never }] },
      tooltip: { trigger: 'axis' as const, axisPointer: { type: 'cross' as const } },
      legend: { top: 0, type: 'scroll', textStyle: { color: chartColors.text, fontSize: 10 } },
      xAxis: [
        { type: 'category' as const, gridIndex: 0, data: xs, boundaryGap: true, axisLabel: { show: false }, axisLine: { lineStyle: { color: chartColors.line } } },
        ...(hasSub
          ? [{ type: 'category' as const, gridIndex: 1, data: xs, boundaryGap: true, axisLabel: { color: chartColors.text, fontSize: 9 }, axisLine: { lineStyle: { color: chartColors.line } } }]
          : []),
      ],
      yAxis: [
        { type: 'value' as const, gridIndex: 0, scale: true, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
        ...(hasSub ? [{ type: 'value' as const, gridIndex: 1, scale: true, axisLabel: { show: false }, splitLine: { show: false } }] : []),
      ],
      dataZoom: [
        { type: 'inside' as const, xAxisIndex: [0, ...(hasSub ? [1] : [])], start: period === 'intraday' ? 0 : 55, end: 100 },
      ],
      series: [
        ...mainSeries.map((s, i) => ({ ...s, xAxisIndex: 0, yAxisIndex: 0, lineStyle: { ...s.lineStyle, color: ['#c76b95', '#c9a24b', '#5a8fd6', '#2f9e8f', '#8b9c46'][i % 5] } })),
        ...(subInd === 'vol' ? volSeries.map((s) => ({ ...s, xAxisIndex: hasSub ? 1 : 0, yAxisIndex: hasSub ? 1 : 0 })) : []),
        ...subSeries.map((s) => ({ ...s, xAxisIndex: 1, yAxisIndex: 1 })),
      ],
    }
  }, [bars, period, mainInd, subInd, showAmount])

  const contextGroup = context?.groups.find((g) => g.topic === contextTab)

  return (
    <div className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
      {/* 左：标的列表 */}
      <div className="flex min-h-0 flex-col border-r border-line">
        <div className="grid gap-2 border-b border-line p-2.5">
          <Select
            value={market}
            onChange={(e) => setMarket(e.target.value as 'stock' | 'futures')}
            aria-label="市场选择"
          >
            <option value="stock">证券（股票 / ETF）</option>
            <option value="futures">期货（主连）</option>
          </Select>
          {market === 'stock' && (
            <div className="flex rounded-lg bg-surface-3/60 p-0.5">
              {(['stock', 'etf'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setAssetType(t)}
                  className={cn('flex-1 rounded-md px-2 py-1.5 text-xs font-medium', assetType === t ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink')}
                >
                  {t === 'stock' ? '个股' : 'ETF'}
                </button>
              ))}
            </div>
          )}
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted/60" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="代码或名称" className="h-8 pl-7 text-xs" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {listError ? (
            <ErrorPane error={listError} onRetry={loadInstruments} />
          ) : instruments == null ? (
            <LoadingPane />
          ) : instruments.length === 0 ? (
            <EmptyPane title="没有匹配标的" />
          ) : (
            <ul className="grid gap-0.5">
              {instruments.map((ins) => (
                <li key={ins.symbol}>
                  <button
                    onClick={() => setSelected(ins)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors',
                      selected?.symbol === ins.symbol ? 'bg-accent-tint font-medium text-accent-strong' : 'text-muted hover:bg-surface-3 hover:text-ink',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{ins.name}</span>
                    <span className="tnum shrink-0 text-xs text-muted/70">{ins.symbol}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* 右：行情详情 */}
      <div className="min-h-0 overflow-y-auto">
        {!selected ? (
          <EmptyPane className="py-24" title="选择一个标的" hint="左侧选择市场与标的查看行情" />
        ) : (
          <div className="p-5">
            {/* 标的头部 */}
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="flex items-center gap-2.5">
                  <h1 className="text-[19px] font-bold tracking-tight text-ink">{snapshot?.name ?? selected.name}</h1>
                  <span className="tnum text-[13px] text-muted">{selected.symbol}</span>
                  {snapshot && <Badge variant={up ? 'good' : 'bad'}>{snapshot.market_status === 'open' ? '交易中' : snapshot.market_status}</Badge>}
                </div>
                {snapshot && (
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-3">
                    <span className={cn('tnum text-[26px] font-bold leading-none', up ? 'text-up' : 'text-down')}>{fmtNum(snapshot.last)}</span>
                    <span className={cn('tnum text-[13px] font-medium', up ? 'text-up' : 'text-down')}>
                      {up ? '+' : ''}
                      {fmtNum(snapshot.change)}（{up ? '+' : ''}
                      {fmtNum(snapshot.change_pct)}%）
                    </span>
                    <span className="tnum text-xs text-muted">
                      今开 {fmtNum(snapshot.open)} · 最高 {fmtNum(snapshot.high)} · 最低 {fmtNum(snapshot.low)} · 昨收 {fmtNum(snapshot.prev_close)} · 量 {fmtInt(snapshot.volume)} · 额 {fmtMoney(snapshot.amount)}
                    </span>
                  </div>
                )}
              </div>
              <Button
                variant="default"
                size="sm"
                disabled={!snapshot}
                onClick={() => {
                  const name = snapshot?.name ?? selected.name
                  const symbol = selected.symbol
                  const periodLabel = period === 'intraday' ? '分时' : period
                  useApp.getState().setActiveConversation(null)
                  useApp
                    .getState()
                    .setComposerSeed(`请分析 ${name}（${symbol}）的${periodLabel}样本行情，包括量价关系和主要风险。`)
                  navigate('/')
                }}
              >
                <MessageSquarePlus size={14} /> 带入对话
              </Button>
            </div>

            {/* 周期 + 指标工具栏 */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <div className="flex rounded-xl bg-surface-3/60 p-1">
                {PERIODS.map((p) => (
                  <button
                    key={p.value}
                    onClick={() => setPeriod(p.value)}
                    className={cn(
                      'rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:text-ink',
                      period === p.value && 'bg-surface text-accent-strong shadow-sm',
                    )}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {period !== 'intraday' && (
                <Select value={mainInd} onChange={(e) => setMainInd(e.target.value as MainIndicator)} className="h-8 w-24 text-xs" aria-label="主图指标">
                  <option value="none">无主图指标</option>
                  <option value="ma">MA</option>
                  <option value="ema">EMA</option>
                  <option value="boll">BOLL</option>
                </Select>
              )}
              <Select value={subInd} onChange={(e) => setSubInd(e.target.value as SubIndicator)} className="h-8 w-28 text-xs" aria-label="副图指标">
                <option value="vol">VOL 成交量</option>
                <option value="macd">MACD</option>
                <option value="rsi">RSI</option>
                <option value="kdj">KDJ</option>
              </Select>
              {subInd === 'vol' && (
                <label className="flex items-center gap-1.5 text-xs text-muted">
                  成交额
                  <Switch checked={showAmount} onCheckedChange={setShowAmount} aria-label="切换成交量/成交额" />
                </label>
              )}
            </div>

            {/* 图表 */}
            <div className="mt-2.5 rounded-2xl border border-line bg-surface p-3">
              {chartError ? (
                <ErrorPane error={chartError} onRetry={() => setPeriod(period)} />
              ) : chartOption ? (
                <Chart option={chartOption} height={420} />
              ) : (
                <LoadingPane label="加载行情…" />
              )}
            </div>

            {/* 盘口 + 上下文 */}
            <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
              <section className="rounded-2xl border border-line bg-surface p-4">
                <h3 className="text-[13px] font-semibold text-ink">五档盘口</h3>
                {!quote ? (
                  <p className="mt-3 text-xs text-muted">暂无盘口数据</p>
                ) : (
                  <div className="mt-2 grid gap-0.5 text-xs tnum">
                    {quote.asks.slice(0, 5).reverse().map(([p, v], i) => (
                      <div key={`a${i}`} className="flex justify-between rounded px-1.5 py-1 hover:bg-surface-3/60">
                        <span className="text-muted">卖{5 - i}</span>
                        <span className="text-down">{fmtNum(p)}</span>
                        <span className="text-muted">{fmtInt(v)}</span>
                      </div>
                    ))}
                    <div className="my-1 h-px bg-line" />
                    {quote.bids.slice(0, 5).map(([p, v], i) => (
                      <div key={`b${i}`} className="flex justify-between rounded px-1.5 py-1 hover:bg-surface-3/60">
                        <span className="text-muted">买{i + 1}</span>
                        <span className="text-up">{fmtNum(p)}</span>
                        <span className="text-muted">{fmtInt(v)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-2xl border border-line bg-surface p-4">
                <div className="flex items-center gap-1">
                  {CONTEXT_TABS.map((t) => (
                    <button
                      key={t.key}
                      onClick={() => setContextTab(t.key)}
                      className={cn('rounded-lg px-3 py-1.5 text-xs font-medium', contextTab === t.key ? 'bg-accent-tint text-accent-strong' : 'text-muted hover:bg-surface-3 hover:text-ink')}
                    >
                      {t.label}
                    </button>
                  ))}
                  {context?.partial && <Badge variant="warn" className="ml-1">部分数据</Badge>}
                </div>
                {!contextGroup || contextGroup.items.length === 0 ? (
                  <p className="mt-3 text-xs text-muted">暂无{CONTEXT_TABS.find((t) => t.key === contextTab)?.label}上下文</p>
                ) : (
                  <dl className="mt-3 grid gap-1.5 sm:grid-cols-2">
                    {contextGroup.items.map((item, i) => (
                      <div key={i} className="flex items-start justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
                        <dt className="shrink-0 text-muted">{item.label}</dt>
                        <dd className="text-right text-ink">{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </section>
            </div>

            <div className="mt-3 pb-2">
              <PageHeader title="" description={<span className="text-[11px]">行情为确定性合成数据（SYNTHETIC-v2），仅供研究演示。{selected.contract_multiplier ? `合约乘数 ${selected.contract_multiplier}。` : ''}{selected.trading_hours ? `交易时段 ${selected.trading_hours}。` : ''}</span>} />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
