// Qube 行情：标的列表 + 报价头 + 分时/多周期 K 线（主副图指标前端计算）+
// 五档盘口 + 行情上下文 + 绘图工具（水平线/线段，markLine）
// 竞态防护：切换标的/周期丢弃迟到响应；增量 updates 按 ts 去重合并
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { marketApi, type Bar, type Instrument, type Period, type Snapshot, type CloseQuote, type MarketContext } from '../../lib/marketApi';
import { boll, ema, kdj, ma, macd, rsi } from '../../lib/indicators';
import { EChart } from '../../components/EChart';
import { StateView } from '../../components/common';
import { fmtNum, fmtMoney, fmtPctSigned, trendClass, fmtDateTime } from '../../lib/format';
import { uiActions } from '../../stores/ui';
import './MarketPage.css';

type MainIndicator = 'none' | 'ma' | 'ema' | 'boll';
type SubIndicator = 'vol' | 'macd' | 'rsi' | 'kdj';

const PERIODS: { value: Period | 'intraday'; label: string }[] = [
  { value: 'intraday', label: '分时' },
  { value: '1m', label: '1分' },
  { value: '5m', label: '5分' },
  { value: '15m', label: '15分' },
  { value: '60m', label: '60分' },
  { value: '1d', label: '日K' },
  { value: '1w', label: '周K' },
  { value: '1M', label: '月K' },
];

/** 绘图对象（水平线/线段） */
interface DrawObject {
  id: string;
  kind: 'hline' | 'segment';
  price?: number;
  from?: [number, number];
  to?: [number, number];
}

export function MarketPage() {
  const [market, setMarket] = useState<'stock' | 'futures'>('stock');
  const [assetType, setAssetType] = useState<'stock' | 'etf' | 'futures'>('stock');
  const [q, setQ] = useState('');
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [instrumentsState, setInstrumentsState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [symbol, setSymbol] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [period, setPeriod] = useState<Period | 'intraday'>('1d');
  const [bars, setBars] = useState<Bar[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [barsState, setBarsState] = useState<'loading' | 'error' | 'success'>('loading');
  const [mainInd, setMainInd] = useState<MainIndicator>('ma');
  const [subInd, setSubInd] = useState<SubIndicator>('vol');
  const [volMode, setVolMode] = useState<'v' | 'a'>('v');
  const [quote, setQuote] = useState<CloseQuote | null>(null);
  const [context, setContext] = useState<MarketContext | null>(null);
  const [contextTab, setContextTab] = useState<'risk' | 'events' | 'flows'>('risk');
  const [drawMode, setDrawMode] = useState<'none' | 'hline'>('none');
  const [drawObjects, setDrawObjects] = useState<DrawObject[]>([]);
  // 竞态防护：请求序号，迟到响应丢弃
  const reqSeq = useRef(0);

  // ---- 标的列表 ----
  useEffect(() => {
    const t = window.setTimeout(() => {
      setInstrumentsState('loading');
      marketApi
        .instruments({ market, asset_type: market === 'futures' ? undefined : assetType, q: q || undefined, limit: 50 })
        .then((p) => {
          setInstruments(p.items);
          setInstrumentsState(p.items.length === 0 ? 'empty' : 'success');
        })
        .catch(() => setInstrumentsState('error'));
    }, 250);
    return () => window.clearTimeout(t);
  }, [market, assetType, q]);

  // ---- 报价头（定时刷新） ----
  useEffect(() => {
    if (!symbol) return;
    const load = () => marketApi.snapshot(market, symbol).then(setSnapshot).catch(() => {});
    void load();
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, [symbol, market]);

  // ---- 五档盘口 + 上下文 ----
  useEffect(() => {
    if (!symbol) return;
    const load = () => marketApi.closeQuote(market, symbol).then(setQuote).catch(() => {});
    void load();
    marketApi.context(market, symbol).then(setContext).catch(() => setContext(null));
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, [symbol, market]);

  // ---- K 线 / 分时加载（含向前翻页） ----
  const loadBars = useCallback(async (sym: string, per: Period | 'intraday', before?: string) => {
    const seq = ++reqSeq.current;
    setBarsState('loading');
    try {
      let resp: { bars: Bar[]; has_more: boolean; next_before: string | null; prev_close?: number };
      if (per === 'intraday') {
        const r = await marketApi.intraday(market, sym);
        resp = { bars: r.bars, has_more: false, next_before: null, prev_close: r.prev_close };
      } else {
        resp = await marketApi.klines({ market, symbol: sym, period: per, limit: 300, before });
      }
      // 竞态防护：切换标的/周期后丢弃迟到响应
      if (seq !== reqSeq.current) return;
      setBars((prev) => {
        if (!before) return resp.bars;
        // 向前翻页：合并并按 ts 去重
        const seen = new Set(resp.bars.map((b) => b.ts));
        return [...resp.bars, ...prev.filter((b) => !seen.has(b.ts))];
      });
      setHasMore(resp.has_more);
      setBarsState('success');
    } catch (e) {
      if (seq !== reqSeq.current) return;
      uiActions.error((e as Error).message);
      setBarsState('error');
    }
  }, [market]);

  useEffect(() => {
    if (!symbol) return;
    setDrawObjects([]); // 切换标的不保留绘图对象
    void loadBars(symbol, period);
  }, [symbol, period, loadBars]);

  // 增量更新（近实时合并去重）
  useEffect(() => {
    if (!symbol || period === 'intraday' || bars.length === 0) return;
    const lastTs = bars[bars.length - 1]?.ts;
    const t = window.setInterval(async () => {
      try {
        const r = await marketApi.klineUpdates({ market, symbol, period, since: lastTs, limit: 50 });
        if (r.bars.length === 0) return;
        setBars((prev) => {
          const map = new Map(prev.map((b) => [b.ts, b]));
          for (const b of r.bars) map.set(b.ts, b); // 同 ts 覆盖=去重合并
          return [...map.values()].sort((a, b) => a.ts.localeCompare(b.ts));
        });
      } catch { /* 静默 */ }
    }, 10000);
    return () => window.clearInterval(t);
  }, [symbol, period, market, bars]);

  // ---- 图表 option（主图 + 副图，指标前端计算） ----
  const option = useMemo<EChartsOption>(() => {
    const closes = bars.map((b) => b.c);
    const ts = bars.map((b) => b.ts.slice(period === '1d' || period === '1w' || period === '1M' ? 0 : 5, period === '1d' || period === '1w' || period === '1M' ? 10 : 16));
    const mainSeries: EChartsOption['series'] = [];
    const subSeries: EChartsOption['series'] = [];
    const addLine = (name: string, data: (number | null)[], color: string, dashed = false) =>
      mainSeries.push({ name, type: 'line', data, showSymbol: false, lineStyle: { width: 1, type: dashed ? 'dashed' : 'solid', color }, itemStyle: { color } });

    if (mainInd === 'ma') {
      addLine('MA5', ma(closes, 5), '#f59e0b');
      addLine('MA20', ma(closes, 20), '#8b5cf6');
      addLine('MA60', ma(closes, 60), '#0ea5e9');
    } else if (mainInd === 'ema') {
      addLine('EMA12', ema(closes, 12), '#f59e0b');
      addLine('EMA26', ema(closes, 26), '#8b5cf6');
    } else if (mainInd === 'boll') {
      const b = boll(closes);
      addLine('BOLL中轨', b.mid, '#f59e0b');
      addLine('BOLL上轨', b.upper, '#16a34a', true);
      addLine('BOLL下轨', b.lower, '#dc2626', true);
    }

    if (period === 'intraday') {
      mainSeries.unshift({
        name: '价格', type: 'line', data: closes, showSymbol: false,
        areaStyle: { opacity: 0.12 },
      } as never);
    } else {
      mainSeries.unshift({
        name: 'K线', type: 'candlestick',
        data: bars.map((b) => [b.o, b.c, b.l, b.h]),
        itemStyle: { color: '#16a34a', color0: '#dc2626', borderColor: '#16a34a', borderColor0: '#dc2626' },
      } as never);
    }

    // 绘图对象 → markLine（水平线）
    const hlines = drawObjects.filter((d) => d.kind === 'hline' && d.price !== undefined);
    if (hlines.length > 0 && mainSeries[0]) {
      (mainSeries[0] as { markLine?: unknown }).markLine = {
        symbol: 'none',
        data: hlines.map((d) => ({ yAxis: d.price, lineStyle: { color: '#22D3EE', type: 'dashed', width: 1.5 }, label: { formatter: `H ${d.price}` } })),
      };
    }

    const gridTop = { left: 56, right: 16, top: 30, height: '55%' };
    const gridSub = { left: 56, right: 16, top: '68%', height: '24%' };
    const xAxisMain = { type: 'category' as const, data: ts };
    const xAxisSub = { type: 'category' as const, data: ts, gridIndex: 1 };

    if (subInd === 'vol') {
      subSeries.push({ name: volMode === 'v' ? '成交量' : '成交额', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: bars.map((b) => b[volMode]) } as never);
    } else if (subInd === 'macd') {
      const m = macd(closes);
      subSeries.push({ name: 'DIF', type: 'line', xAxisIndex: 1, yAxisIndex: 1, showSymbol: false, data: m.dif } as never);
      subSeries.push({ name: 'DEA', type: 'line', xAxisIndex: 1, yAxisIndex: 1, showSymbol: false, data: m.dea } as never);
      subSeries.push({ name: 'MACD', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: m.hist } as never);
    } else if (subInd === 'rsi') {
      subSeries.push({ name: 'RSI14', type: 'line', xAxisIndex: 1, yAxisIndex: 1, showSymbol: false, data: rsi(closes) } as never);
    } else if (subInd === 'kdj') {
      const k = kdj(bars);
      subSeries.push({ name: 'K', type: 'line', xAxisIndex: 1, yAxisIndex: 1, showSymbol: false, data: k.k } as never);
      subSeries.push({ name: 'D', type: 'line', xAxisIndex: 1, yAxisIndex: 1, showSymbol: false, data: k.d } as never);
      subSeries.push({ name: 'J', type: 'line', xAxisIndex: 1, yAxisIndex: 1, showSymbol: false, data: k.j } as never);
    }

    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, type: 'scroll' },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [gridTop, gridSub] as never,
      xAxis: [xAxisMain, xAxisSub] as never,
      yAxis: [
        { scale: true, gridIndex: 0 },
        { scale: true, gridIndex: 1 },
      ],
      series: [...mainSeries, ...subSeries],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1], start: 60, end: 100 },
        { type: 'slider', xAxisIndex: [0, 1], start: 60, end: 100, top: '94%' },
      ],
    };
  }, [bars, period, mainInd, subInd, volMode, drawObjects]);

  const selectedInstrument = instruments.find((i) => i.symbol === symbol);

  return (
    <div className="qa-page qa-market-page" style={{ maxWidth: 'none' }}>
      <div className="qa-split">
        {/* 左栏：市场选择 + 搜索 + 标的列表 */}
        <div className="qa-split-pane qa-market-left" style={{ flex: '0 0 250px' }}>
          <div className="qa-row" style={{ marginBottom: 8 }}>
            <select className="qa-select" style={{ width: 'auto' }} value={market} aria-label="市场" onChange={(e) => {
              const m = e.target.value as 'stock' | 'futures';
              setMarket(m);
              setAssetType(m === 'futures' ? 'futures' : 'stock');
              setSymbol(null);
            }}>
              <option value="stock">股票</option>
              <option value="futures">期货</option>
            </select>
            {market === 'stock' && (
              <select className="qa-select" style={{ width: 'auto' }} value={assetType} aria-label="证券类型" onChange={(e) => setAssetType(e.target.value as 'stock' | 'etf')}>
                <option value="stock">个股</option>
                <option value="etf">ETF</option>
              </select>
            )}
          </div>
          <input className="qa-input" placeholder="代码或名称搜索" value={q} aria-label="标的搜索" onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />
          <div className="qa-card" style={{ padding: 4, overflowY: 'auto', flex: 1 }}>
            <StateView state={instrumentsState} error="标的加载失败" onRetry={() => setQ('')} emptyText="无匹配标的">
              <ul className="qa-market-list" role="listbox" aria-label="标的列表">
                {instruments.map((i) => (
                  <li
                    key={i.symbol}
                    role="option"
                    aria-selected={symbol === i.symbol}
                    tabIndex={0}
                    className={symbol === i.symbol ? 'qa-market-item--active' : ''}
                    onClick={() => setSymbol(i.symbol)}
                    onKeyDown={(e) => e.key === 'Enter' && setSymbol(i.symbol)}
                  >
                    <span className="qa-row qa-row--between">
                      <span>{i.name}</span>
                      <span className="qa-mono qa-muted" style={{ fontSize: 11 }}>{i.symbol}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </StateView>
          </div>
        </div>

        {/* 右栏：报价 + 图表 + 盘口/上下文 */}
        <div className="qa-split-pane">
          {!symbol ? (
            <StateView state="empty" emptyText="从左侧选择或搜索一个标的开始查看行情。" />
          ) : (
            <>
              {/* 报价头 */}
              <div className="qa-card qa-card-pad" style={{ marginBottom: 12 }}>
                <div className="qa-row" style={{ gap: 18, flexWrap: 'wrap' }}>
                  <div>
                    <div className="qa-row"><strong style={{ fontSize: 'var(--qa-fs-headline)' }}>{selectedInstrument?.name ?? symbol}</strong>
                    <span className="qa-mono qa-muted">{symbol}</span></div>
                    {snapshot && (
                      <div className="qa-row" style={{ gap: 12, marginTop: 4 }}>
                        <strong style={{ fontSize: 'var(--qa-fs-display)' }}>{fmtNum(snapshot.last)}</strong>
                        <span className={trendClass(snapshot.change)}>
                          {snapshot.change > 0 ? '+' : ''}{fmtNum(snapshot.change)}（{fmtPctSigned(snapshot.change_pct)}）
                        </span>
                      </div>
                    )}
                  </div>
                  {snapshot && (
                    <dl className="qa-market-quote-dl">
                      <div><dt>今开</dt><dd>{fmtNum(snapshot.open)}</dd></div>
                      <div><dt>最高</dt><dd>{fmtNum(snapshot.high)}</dd></div>
                      <div><dt>最低</dt><dd>{fmtNum(snapshot.low)}</dd></div>
                      <div><dt>昨收</dt><dd>{fmtNum(snapshot.prev_close)}</dd></div>
                      <div><dt>成交量</dt><dd>{fmtMoney(snapshot.volume, 0)}</dd></div>
                      <div><dt>成交额</dt><dd>{fmtMoney(snapshot.amount, 0)}</dd></div>
                      <div><dt>状态</dt><dd>{snapshot.market_status === 'open' ? '交易中' : '已收盘'}</dd></div>
                      <div><dt>时间</dt><dd>{fmtDateTime(snapshot.ts)}</dd></div>
                    </dl>
                  )}
                </div>
              </div>

              {/* 周期 + 指标 + 绘图工具 */}
              <div className="qa-row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
                <div role="tablist" aria-label="周期" className="qa-row">
                  {PERIODS.map((p) => (
                    <button key={p.value} role="tab" aria-selected={period === p.value} className={`qa-btn qa-btn--sm ${period === p.value ? 'qa-btn--primary' : ''}`} onClick={() => setPeriod(p.value)}>
                      {p.label}
                    </button>
                  ))}
                </div>
                <select className="qa-select qa-market-select" value={mainInd} aria-label="主图指标" onChange={(e) => setMainInd(e.target.value as MainIndicator)}>
                  <option value="ma">主图 MA</option>
                  <option value="ema">主图 EMA</option>
                  <option value="boll">主图 BOLL</option>
                  <option value="none">主图 无</option>
                </select>
                <select className="qa-select qa-market-select" value={subInd} aria-label="副图指标" onChange={(e) => setSubInd(e.target.value as SubIndicator)}>
                  <option value="vol">副图 VOL</option>
                  <option value="macd">副图 MACD</option>
                  <option value="rsi">副图 RSI</option>
                  <option value="kdj">副图 KDJ</option>
                </select>
                {subInd === 'vol' && (
                  <button className="qa-btn qa-btn--sm" onClick={() => setVolMode((m) => (m === 'v' ? 'a' : 'v'))}>
                    {volMode === 'v' ? '成交量 ⇄ 成交额' : '成交额 ⇄ 成交量'}
                  </button>
                )}
                {/* 绘图工具 */}
                <button
                  className={`qa-btn qa-btn--sm ${drawMode === 'hline' ? 'qa-btn--accent' : ''}`}
                  aria-pressed={drawMode === 'hline'}
                  onClick={() => {
                    if (drawMode === 'none') {
                      setDrawMode('hline');
                      uiActions.toast('已在最新价绘制水平线；切换标的后绘图不保留', 'info');
                      const price = snapshot?.last ?? bars[bars.length - 1]?.c;
                      if (price) setDrawObjects((l) => [...l, { id: `h-${Date.now()}`, kind: 'hline', price }]);
                      setDrawMode('none');
                    }
                  }}
                >
                  ／ 水平线
                </button>
                <span className="qa-badge">{drawObjects.length} 个绘图对象</span>
                {drawObjects.length > 0 && (
                  <button className="qa-btn qa-btn--sm" onClick={async () => {
                    const ok = await uiActions.confirm({ title: '清空绘图', body: '将删除图上全部水平线等绘图对象。', confirmText: '清空', danger: true });
                    if (ok) setDrawObjects([]);
                  }}>清空绘图</button>
                )}
              </div>

              <div className="qa-card qa-card-pad" style={{ marginBottom: 12 }}>
                <StateView state={barsState} error="行情加载失败" onRetry={() => symbol && void loadBars(symbol, period)} loadingText="加载行情…">
                  {bars.length > 0 ? (
                    <>
                      <EChart option={option} height={420} ariaLabel={`${symbol} 行情图表（${period}）`} />
                      <div className="qa-row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
                        <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
                          {bars.length} 根 bar · 最新 {fmtNum(bars[bars.length - 1].c)}（文本替代）
                        </span>
                        {hasMore && period !== 'intraday' && (
                          <button className="qa-btn qa-btn--sm" onClick={() => symbol && void loadBars(symbol, period, bars[0].ts)}>
                            ← 加载更早历史
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="qa-muted">该周期暂无数据。</p>
                  )}
                </StateView>
              </div>

              {/* 盘口 + 上下文 */}
              <div className="qa-split">
                <div className="qa-card qa-card-pad">
                  <strong>五档盘口</strong>
                  {quote ? (
                    <table className="qa-table" style={{ marginTop: 8 }} aria-label="五档盘口">
                      <thead><tr><th>档位</th><th>买价</th><th>量</th><th>卖价</th><th>量</th></tr></thead>
                      <tbody>
                        {[0, 1, 2, 3, 4].map((i) => (
                          <tr key={i}>
                            <td>{i + 1}</td>
                            <td className="qa-num--up">{fmtNum(quote.bids[i]?.[0])}</td>
                            <td>{quote.bids[i]?.[1] ?? '—'}</td>
                            <td className="qa-num--down">{fmtNum(quote.asks[i]?.[0])}</td>
                            <td>{quote.asks[i]?.[1] ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>盘口不可用（可能非交易时段）。</p>
                  )}
                </div>
                <div className="qa-card qa-card-pad">
                  <div role="tablist" aria-label="行情上下文" className="qa-row" style={{ marginBottom: 8 }}>
                    {(['risk', 'events', 'flows'] as const).map((t) => (
                      <button key={t} role="tab" aria-selected={contextTab === t} className={`qa-btn qa-btn--sm ${contextTab === t ? 'qa-btn--primary' : ''}`} onClick={() => setContextTab(t)}>
                        {{ risk: '风险', events: '事件', flows: '资金' }[t]}
                      </button>
                    ))}
                  </div>
                  {context ? (
                    <ul className="qa-market-ctx">
                      {context.groups.filter((g) => g.topic === contextTab).flatMap((g) => g.items).map((item, i) => (
                        <li key={i}><span className="qa-muted">{item.label}</span><span>{item.value}</span></li>
                      ))}
                    </ul>
                  ) : (
                    <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>上下文不可用。</p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
