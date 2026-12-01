import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiRequest } from '@/lib/api'
import { cn, fmtNum, signColor } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, Input } from '@/components/ui/primitives'
import { Dialog, SheetContent } from '@/components/ui/overlays'
import { KlineChart } from '@/components/charts/Charts'
import type { KlineBar, MarketInstrument } from '@/types/api'

const TAPE_SYMBOLS = [
  { symbol: 'SH000001', market: 'stock', label: '上证指数' },
  { symbol: '510300.SH', market: 'stock', label: '沪深300ETF' },
  { symbol: '510050.SH', market: 'stock', label: '上证50ETF' },
  { symbol: '159915.SZ', market: 'stock', label: '创业板ETF' },
  { symbol: 'RB', market: 'futures', label: '螺纹钢主连' },
]

export function MarketPage() {
  const navigate = useNavigate()
  const { pushToast, prefs, toggleWatchlist, setPrefillPrompt, setActiveConvId } = useAppStore()
  const watchlist = prefs.watchlist || []
  const [marketTab, setMarketTab] = useState<'star' | 'stock' | 'etf' | 'futures'>('stock')
  const [search, setSearch] = useState('')
  const [instruments, setInstruments] = useState<MarketInstrument[]>([])
  const [totalInstruments, setTotalInstruments] = useState(0)
  const [selected, setSelected] = useState<MarketInstrument | null>(null)
  const [tape, setTape] = useState<{ symbol: string; market: string; label: string; last?: number; change_pct?: number }[]>(TAPE_SYMBOLS)
  const [period, setPeriod] = useState<'intraday' | '5m' | '15m' | '60m' | '1d' | '1w'>('1d')
  const [showMA, setShowMA] = useState(true)
  const [showBOLL, setShowBOLL] = useState(false)
  const [subType, setSubType] = useState<'VOL' | 'MACD' | 'RSI'>('VOL')
  const [drawHlineMode, setDrawHlineMode] = useState(false)
  const [hLines, setHLines] = useState<number[]>([])

  const [snapshot, setSnapshot] = useState<any>(null)
  const [bars, setBars] = useState<KlineBar[]>([])
  const [dataSource, setDataSource] = useState<string>('')
  const [orderbook, setOrderbook] = useState<{ bids: [number, number][]; asks: [number, number][] } | null>(null)
  const [context, setContext] = useState<{ groups: { topic: string; items: { label: string; value: string }[] }[] } | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<string>('')
  const [mobileListOpen, setMobileListOpen] = useState(false)
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  )

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)')
    const onChange = () => {
      setIsMobileViewport(mq.matches)
      if (!mq.matches) setMobileListOpen(false)
    }
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const loadInstruments = useCallback(async () => {
    try {
      if (marketTab === 'star') {
        const res = await apiRequest<{ items: MarketInstrument[] }>(`/market/instruments?limit=100${search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ''}`)
        const all = res.items || []
        const bySym = new Map(all.map((i) => [i.symbol, i]))
        const starred: MarketInstrument[] = watchlist
          .map(
            (sym) =>
              bySym.get(sym) || {
                symbol: sym,
                name: sym,
                market: sym.includes('.') ? 'stock' : 'futures',
                asset_type: sym.startsWith('5') || sym.startsWith('15') ? 'etf' : sym.includes('.') ? 'stock' : 'futures',
              }
          )
          .filter((i) => !search.trim() || (i.symbol + i.name).toLowerCase().includes(search.trim().toLowerCase()))
        setInstruments(starred)
        setTotalInstruments(starred.length)
        setSelected((prev) => (prev && starred.some((i) => i.symbol === prev.symbol) ? prev : starred[0] || null))
        return
      }
      const m = marketTab === 'futures' ? 'futures' : 'stock'
      const p = new URLSearchParams({ market: m, limit: '100' })
      if (marketTab === 'etf') p.set('asset_type', 'etf')
      else if (marketTab === 'stock') p.set('asset_type', 'stock')
      if (search.trim()) p.set('q', search.trim())
      const res = await apiRequest<{ items: MarketInstrument[]; total?: number }>(`/market/instruments?${p}`)
      const list = res.items || []
      setInstruments(list)
      setTotalInstruments(res.total ?? list.length)
      setSelected((prev) => (prev && list.some((i) => i.symbol === prev.symbol) ? prev : list[0] || null))
    } catch {}
  }, [marketTab, search, watchlist])

  useEffect(() => {
    Promise.all(
      TAPE_SYMBOLS.map(async (item) => {
        try {
          const snap = await apiRequest<any>(`/market/snapshot?market=${item.market}&symbol=${encodeURIComponent(item.symbol)}`)
          return { ...item, last: snap?.last, change_pct: snap?.change_pct }
        } catch {
          return item
        }
      })
    ).then(setTape)
  }, [])

  useEffect(() => {
    loadInstruments()
  }, [loadInstruments])

  const fetchMarketData = useCallback(
    async (target: MarketInstrument, per: typeof period, forceRefresh = false) => {
      const m = target.market === 'futures' ? 'futures' : 'stock'
      const sym = encodeURIComponent(target.symbol)
      if (forceRefresh) setRefreshing(true)
      try {
        const [snap, kl, ob, ctx] = await Promise.all([
          apiRequest<any>(`/market/snapshot?market=${m}&symbol=${sym}${forceRefresh ? '&refresh=1' : ''}`).catch(() => null),
          per === 'intraday'
            ? apiRequest<{ bars: KlineBar[]; data_source?: string; data_version?: string }>(`/market/intraday?market=${m}&symbol=${sym}`).catch(() => ({ bars: [] }))
            : apiRequest<{ bars: KlineBar[]; data_source?: string; data_version?: string }>(`/market/klines?market=${m}&symbol=${sym}&period=${per}&limit=90`).catch(() => ({ bars: [] })),
          apiRequest<any>(`/market/close-quote?market=${m}&symbol=${sym}`).catch(() => null),
          apiRequest<any>(`/market/context?market=${m}&symbol=${sym}`).catch(() => null),
        ])
        setSnapshot(snap)
        setBars(kl?.bars || [])
        setDataSource((kl as any)?.data_version || (kl as any)?.data_source || snap?.data_version || '')
        setOrderbook(ob)
        setContext(ctx)
        const now = new Date()
        setLastUpdated(
          `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
        )
      } finally {
        if (forceRefresh) setRefreshing(false)
      }
    },
    []
  )

  useEffect(() => {
    if (!selected) return
    setHLines([])
    fetchMarketData(selected, period, false)
  }, [selected, period, fetchMarketData])

  useEffect(() => {
    if (!selected || !autoRefresh) return
    const timer = window.setInterval(() => {
      fetchMarketData(selected, period, false)
    }, 15000)
    return () => window.clearInterval(timer)
  }, [selected, period, autoRefresh, fetchMarketData])

  const maxBookVol = Math.max(
    1,
    ...(orderbook?.asks || []).map((a) => a[1]),
    ...(orderbook?.bids || []).map((b) => b[1])
  )

  const renderInstrumentList = (closeDrawerOnSelect: boolean) => (
    <>
      <div className="px-3 py-2 border-b border-border bg-card-subtle text-[11px] text-muted-foreground flex justify-between shrink-0">
        <span>名称 / 代码</span>
        <span className="font-mono tabular-nums">共 {totalInstruments.toLocaleString()} 只</span>
      </div>
      <div className="flex-1 overflow-y-auto divide-y divide-border">
        {instruments.map((ins) => {
          const starred = watchlist.includes(ins.symbol)
          return (
            <div
              key={ins.symbol}
              onClick={() => {
                setSelected(ins)
                if (closeDrawerOnSelect) setMobileListOpen(false)
              }}
              className={cn(
                'w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors cursor-pointer',
                selected?.symbol === ins.symbol ? 'bg-accent' : 'hover:bg-card-subtle'
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium truncate">{ins.name}</div>
                <div className="text-[10.5px] font-mono text-muted-foreground">{ins.symbol}</div>
              </div>
              <button
                type="button"
                aria-label={starred ? '取消自选' : '加入自选'}
                onClick={(e) => {
                  e.stopPropagation()
                  const added = toggleWatchlist(ins.symbol)
                  pushToast({ title: added ? `已加入自选：${ins.name}` : `已移出自选：${ins.name}`, variant: added ? 'success' : 'default' })
                }}
                className={cn(
                  'h-6 w-6 rounded-md inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer',
                  starred ? 'text-warn hover:bg-warn-soft' : 'text-muted-foreground/45 hover:text-foreground hover:bg-muted'
                )}
                title={starred ? '取消自选' : '加入自选'}
              >
                <Icon name={starred ? 'starFilled' : 'star'} size={13} />
              </button>
            </div>
          )
        })}
      </div>
    </>
  )

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 md:px-4 py-2.5 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <h1 className="text-base font-semibold tracking-tight whitespace-nowrap hidden md:block">星图行情</h1>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setMobileListOpen(true)}
            className="lg:hidden"
          >
            <Icon name="list" size={13} /> 切换标的
          </Button>
          <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border overflow-x-auto scrollbar-none max-w-full">
            {(
              [
                { id: 'star', l: `自选 (${watchlist.length})` },
                { id: 'stock', l: 'A 股' },
                { id: 'etf', l: 'ETF' },
                { id: 'futures', l: '期货' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMarketTab(m.id)}
                className={cn('h-6.5 px-2.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap', marketTab === m.id ? 'bg-card shadow-2xs' : 'text-muted-foreground')}
              >
                {m.l}
              </button>
            ))}
          </div>
          {dataSource && (
            <Badge variant={dataSource.toUpperCase().includes('AKSHARE') ? 'ok' : 'brass'}>
              {dataSource}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {selected && (
            <Button
              variant="soft"
              size="xs"
              onClick={() => {
                const priceInfo = snapshot?.last ? `（最新价 ${fmtNum(snapshot.last, 2)}）` : ''
                setPrefillPrompt(`请帮我分析 ${selected.name}（${selected.symbol}）${priceInfo} 近期的走势、波动特征与量化策略机会，并给出可回测思路。`)
                setActiveConvId(null)
                navigate('/')
              }}
            >
              <Icon name="chat" size={12} /> 带入对话
            </Button>
          )}
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
              autoRefresh
                ? 'border-ok/35 bg-ok-soft text-ok'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            )}
            title="每 15 秒自动轮询最新行情"
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', autoRefresh ? 'bg-ok animate-pulse' : 'bg-muted-foreground/50')} />
            <span>{autoRefresh ? '15s 自动' : '已暂停'}</span>
            {lastUpdated && <span className="hidden sm:inline font-mono tabular-nums text-[0.6875rem] opacity-80">{lastUpdated}</span>}
          </button>
          <Button
            variant="secondary"
            size="xs"
            disabled={!selected || refreshing}
            onClick={() => selected && fetchMarketData(selected, period, true)}
          >
            <Icon name="refresh" size={12} className={refreshing ? 'animate-spin' : ''} />
            {refreshing ? '更新中' : '刷新'}
          </Button>
          <div className="relative hidden lg:block w-40 xl:w-48">
            <Icon name="search" size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索代码或名称..." className="pl-7.5 h-7 text-xs" />
          </div>
        </div>
      </header>

      {/* Index Tape Bar */}
      <div className="scrollbar-none flex items-center gap-1.5 overflow-x-auto border-b border-border bg-card-subtle px-3 md:px-4 py-1.5 shrink-0">
        {tape.map((t) => {
          const pct = t.change_pct ?? 0
          return (
            <button
              key={t.symbol}
              type="button"
              onClick={() => {
                setSelected({
                  symbol: t.symbol,
                  name: t.label,
                  market: t.market,
                  asset_type: t.market === 'futures' ? 'futures' : t.symbol.startsWith('5') || t.symbol.startsWith('15') ? 'etf' : 'stock',
                })
              }}
              className={cn(
                'inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs shrink-0 transition-colors cursor-pointer',
                selected?.symbol === t.symbol ? 'border-primary/40 bg-accent' : 'border-transparent hover:bg-card'
              )}
            >
              <span className="font-medium text-foreground">{t.label}</span>
              <span className="font-mono tabular-nums font-semibold">{t.last != null ? fmtNum(t.last, 2) : '—'}</span>
              {t.change_pct != null && (
                <span className={cn('font-mono tabular-nums text-[11px] font-medium', signColor(pct))}>
                  {pct >= 0 ? '+' : ''}
                  {pct.toFixed(2)}%
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* 3-Column Terminal on >= lg; Watchlist moved to Drawer on < lg so K-line is above the fold */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[196px_minmax(0,1fr)_208px] xl:grid-cols-[240px_minmax(0,1fr)_264px] gap-2.5 p-2.5 lg:p-3 overflow-y-auto lg:overflow-hidden">
        {/* Left Watchlist (Desktop >= 1024px) */}
        <Card className="hidden lg:flex flex-col min-h-0 overflow-hidden">
          {renderInstrumentList(false)}
        </Card>

        {/* Center Chart + Quote + Context */}
        <Card className="flex flex-col lg:min-h-0 lg:overflow-y-auto">
          {selected && (
            <div className="px-3.5 md:px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setMobileListOpen(true)}
                    className="lg:hidden inline-flex items-center gap-1 text-base font-semibold hover:text-primary cursor-pointer"
                  >
                    <span>{selected.name}</span>
                    <Icon name="chevronDown" size={14} className="text-muted-foreground" />
                  </button>
                  <span className="hidden lg:inline text-base font-semibold">{selected.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{selected.symbol}</span>
                </div>
                {snapshot && (
                  <div className="flex items-baseline gap-2.5 mt-1 font-mono tabular-nums">
                    <span className={cn('text-xl sm:text-2xl font-bold tracking-tight', signColor(snapshot.change))}>
                      {fmtNum(snapshot.last, 2)}
                    </span>
                    <span className={cn('text-xs font-semibold', signColor(snapshot.change))}>
                      {fmtNum(snapshot.change, 2, true)} ({snapshot.change_pct >= 0 ? '+' : ''}{(Number(snapshot.change_pct) * (Math.abs(snapshot.change_pct) < 1 ? 100 : 1)).toFixed(2)}%)
                    </span>
                  </div>
                )}
              </div>

              {snapshot && (
                <div className="grid grid-cols-3 gap-x-3 sm:gap-x-4 gap-y-1 text-[11px] sm:text-[11.5px] font-mono w-full sm:w-auto">
                  <div><span className="text-muted-foreground font-sans">今开 </span>{fmtNum(snapshot.open, 2)}</div>
                  <div><span className="text-muted-foreground font-sans">最高 </span><span className="text-pos">{fmtNum(snapshot.high, 2)}</span></div>
                  <div><span className="text-muted-foreground font-sans">昨收 </span>{fmtNum(snapshot.prev_close, 2)}</div>
                  <div><span className="text-muted-foreground font-sans">最低 </span><span className="text-neg">{fmtNum(snapshot.low, 2)}</span></div>
                  <div><span className="text-muted-foreground font-sans">成交量 </span>{fmtNum((snapshot.volume || 0) / 10000, 1)}万</div>
                  <div><span className="text-muted-foreground font-sans">状态 </span>{snapshot.market_status || '正常'}</div>
                </div>
              )}
            </div>
          )}

          {/* Toolbar */}
          <div className="px-3 md:px-3.5 py-2 border-b border-border bg-card-subtle flex items-center gap-2 overflow-x-auto scrollbar-none shrink-0">
            <div className="flex items-center gap-1 shrink-0">
              {(
                [
                  { id: 'intraday', l: '分时' },
                  { id: '5m', l: '5分' },
                  { id: '15m', l: '15分' },
                  { id: '60m', l: '60分' },
                  { id: '1d', l: '日K' },
                  { id: '1w', l: '周K' },
                ] as const
              ).map((p) => (
                <Button key={p.id} size="xs" variant={period === p.id ? 'default' : 'ghost'} onClick={() => setPeriod(p.id)}>
                  {p.l}
                </Button>
              ))}
            </div>

            <span className="w-px h-3.5 bg-border shrink-0" />

            <div className="flex items-center gap-1 shrink-0">
              <Button size="xs" variant={showMA ? 'soft' : 'ghost'} onClick={() => setShowMA(!showMA)}>MA</Button>
              <Button size="xs" variant={showBOLL ? 'soft' : 'ghost'} onClick={() => setShowBOLL(!showBOLL)}>BOLL</Button>
              <span className="w-px h-3.5 bg-border mx-1" />
              {(['VOL', 'MACD', 'RSI'] as const).map((s) => (
                <Button key={s} size="xs" variant={subType === s ? 'soft' : 'ghost'} onClick={() => setSubType(s)}>{s}</Button>
              ))}
              <span className="w-px h-3.5 bg-border mx-1" />
              <Button
                size="xs"
                variant={drawHlineMode ? 'default' : 'secondary'}
                onClick={() => setDrawHlineMode(!drawHlineMode)}
              >
                {drawHlineMode ? '点击画线...' : '水平线'}
              </Button>
              {hLines.length > 0 && (
                <Button size="xs" variant="ghost" className="text-err" onClick={() => setHLines([])}>
                  清空({hLines.length})
                </Button>
              )}
            </div>
          </div>

          <div className="p-2 md:p-2.5">
            {bars.length > 0 ? (
              <KlineChart
                bars={bars}
                period={period}
                showMA={showMA}
                showBOLL={showBOLL}
                subType={subType}
                hLines={hLines}
                onClickPrice={
                  drawHlineMode
                    ? (price) => {
                        setHLines((prev) => [...prev, price])
                        setDrawHlineMode(false)
                        pushToast({ title: '已添加水平价格线', description: `参考价 ${price.toFixed(2)}`, variant: 'success' })
                      }
                    : undefined
                }
                height={isMobileViewport ? 290 : 355}
              />
            ) : (
              <div
                style={{ height: isMobileViewport ? 290 : 355 }}
                className="flex items-center justify-center text-xs text-muted-foreground"
              >
                {selected ? '正在加载行情 K 线数据...' : '正在获取行情标的列表...'}
              </div>
            )}
          </div>

          {context?.groups && context.groups.length > 0 && (
            <div className="border-t border-border p-3.5 grid grid-cols-1 md:grid-cols-2 gap-3">
              {context.groups.slice(0, 2).map((g) => (
                <div key={g.topic} className="rounded-lg border border-border bg-card-subtle p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">{g.topic}</div>
                  <div className="flex flex-col gap-1 text-xs">
                    {g.items.slice(0, 4).map((it, idx) => (
                      <div key={idx} className="flex justify-between gap-2">
                        <span className="text-muted-foreground">{it.label}</span>
                        <span className="font-mono font-medium">{it.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Right 5-Level Orderbook & Events */}
        <div className="flex flex-col gap-3 min-h-0">
          <Card className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-border text-xs font-semibold">五档盘口</div>
            <div className="flex-1 overflow-y-auto py-1.5 font-mono tabular-nums text-xs">
              {(orderbook?.asks || []).slice().reverse().map((a, idx) => (
                <div key={`a-${idx}`} className="relative grid grid-cols-[40px_1fr_64px] px-3 py-1 items-center">
                  <div className="absolute right-0 top-0.5 bottom-0.5 bg-muted/80" style={{ width: `${Math.round((a[1] / maxBookVol) * 80)}%` }} />
                  <span className="text-muted-foreground font-sans relative">卖{5 - idx}</span>
                  <span className={cn('font-medium relative', signColor(a[0] - (snapshot?.prev_close ?? a[0])))}>{fmtNum(a[0], 2)}</span>
                  <span className="text-right relative">{a[1]}</span>
                </div>
              ))}
              <div className="my-1.5 mx-3 py-1.5 border-y border-border flex justify-between items-center">
                <span className="text-[0.6875rem] text-muted-foreground font-sans">最新</span>
                <span className={cn('font-semibold text-sm', signColor(snapshot?.change))}>{fmtNum(snapshot?.last, 2)}</span>
              </div>
              {(orderbook?.bids || []).map((b, idx) => (
                <div key={`b-${idx}`} className="relative grid grid-cols-[40px_1fr_64px] px-3 py-1 items-center">
                  <div className="absolute right-0 top-0.5 bottom-0.5 bg-muted/80" style={{ width: `${Math.round((b[1] / maxBookVol) * 80)}%` }} />
                  <span className="text-muted-foreground font-sans relative">买{idx + 1}</span>
                  <span className={cn('font-medium relative', signColor(b[0] - (snapshot?.prev_close ?? b[0])))}>{fmtNum(b[0], 2)}</span>
                  <span className="text-right relative">{b[1]}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>

      {/* Mobile Watchlist / Instrument Drawer (< 768px) */}
      <Dialog open={mobileListOpen} onOpenChange={setMobileListOpen}>
        <SheetContent
          side="left"
          className="w-[86vw] max-w-[340px]"
          title="选择行情标的"
          description="支持 A 股、ETF、期货主连及个人自选股"
        >
          <div className="flex flex-col gap-3 h-full min-h-0">
            <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border overflow-x-auto scrollbar-none shrink-0">
              {(
                [
                  { id: 'star', l: `自选 (${watchlist.length})` },
                  { id: 'stock', l: 'A 股' },
                  { id: 'etf', l: 'ETF' },
                  { id: 'futures', l: '期货' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMarketTab(m.id)}
                  className={cn(
                    'flex-1 h-7 px-2 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap',
                    marketTab === m.id ? 'bg-card shadow-2xs' : 'text-muted-foreground'
                  )}
                >
                  {m.l}
                </button>
              ))}
            </div>
            <div className="relative shrink-0">
              <Icon name="search" size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索代码或名称..."
                className="pl-8"
              />
            </div>
            <Card className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {renderInstrumentList(true)}
            </Card>
          </div>
        </SheetContent>
      </Dialog>
    </div>
  )
}
