import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, apiPage } from "../api/client";
import {
  boll,
  ema,
  kdj,
  macd,
  mergeBars,
  newDrawing,
  rsi,
  sma,
  toPixel,
  type Bar,
  type DataPoint,
  type DrawTool,
  type Drawing,
} from "../state/kline";

export interface Instrument {
  symbol: string;
  name: string;
  trading_code: string;
  exchange: string;
  asset_type: string;
  market: string;
  contract_multiplier?: number;
  dominant_id?: string;
}

interface Snapshot {
  symbol: string;
  name: string;
  trading_day: string;
  last: number;
  change: number;
  change_pct: number | null;
  open: number;
  high: number;
  low: number;
  prev_close: number;
  volume: number;
  amount: number;
  contract?: { dominant_id?: string; contract_multiplier?: number };
}

interface KlineData {
  bars: Bar[];
  has_more: boolean;
  next_before: string | null;
  gaps: string[];
}

interface IntradayData {
  trading_day: string;
  data_time: string;
  prev_close: number;
  bars: Bar[];
}

interface QuoteLevel {
  level: number;
  price: number;
  volume: number;
}

interface CloseQuote {
  trading_day: string;
  quote_time: string;
  depth: number;
  bids: QuoteLevel[];
  asks: QuoteLevel[];
}

interface ContextData {
  data_time: string;
  partial: boolean;
  groups: Record<string, { title: string; detail: string; level: string }[]>;
}

const PERIODS = ["1m", "5m", "15m", "60m", "1d", "1w", "1M"];
const PERIOD_LABEL: Record<string, string> = {
  "1m": "1分",
  "5m": "5分",
  "15m": "15分",
  "60m": "60分",
  "1d": "日",
  "1w": "周",
  "1M": "月",
};
const W = 760;
const H = 320;

const MARKET_TABS: { key: string; market: string; assetType?: string; label: string }[] = [
  { key: "stock", market: "stock", label: "股票" },
  { key: "etf", market: "stock", assetType: "etf", label: "ETF" },
  { key: "futures", market: "futures", label: "期货" },
];

const TOOLS: { tool: DrawTool; label: string; clicks: number }[] = [
  { tool: "segment", label: "线段", clicks: 2 },
  { tool: "ray", label: "射线", clicks: 2 },
  { tool: "hline", label: "水平线", clicks: 1 },
  { tool: "vline", label: "垂直线", clicks: 1 },
  { tool: "fib", label: "斐波那契", clicks: 2 },
  { tool: "text", label: "文字", clicks: 1 },
];

/** 行情工作台：检索 + 分时/K 线 + 指标 + 绘图 + 五档盘口 + 标的信息。 */
export function MarketPage() {
  const [tab, setTab] = useState("stock");
  const [keyword, setKeyword] = useState("");
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [symbol, setSymbol] = useState("");
  const [period, setPeriod] = useState("1d");
  const [mode, setMode] = useState<"kline" | "intraday">("kline");
  const [bars, setBars] = useState<Bar[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [gaps, setGaps] = useState<string[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [context, setContext] = useState<ContextData | null>(null);
  const [quote, setQuote] = useState<CloseQuote | null>(null);
  const [mainInd, setMainInd] = useState("MA");
  const [subInd, setSubInd] = useState("VOL");
  const [volBasis, setVolBasis] = useState<"volume" | "amount">("volume");
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [activeTool, setActiveTool] = useState<DrawTool | null>(null);
  const pendingRef = useRef<DataPoint[] | null>(null);
  const [errMsg, setErrMsg] = useState("");

  const market = MARKET_TABS.find((t) => t.key === tab)?.market ?? "stock";
  const assetType = MARKET_TABS.find((t) => t.key === tab)?.assetType;

  useEffect(() => {
    const params: Record<string, unknown> = { market, offset: 0, limit: 50 };
    if (assetType) params.asset_type = assetType;
    apiPage<Instrument>("/market/instruments", params)
      .then((p) => setInstruments(p.items))
      .catch(() => setInstruments([]));
  }, [market, assetType]);

  const loadKlines = useCallback(
    async (sym: string, pd: string, before?: string) => {
      try {
        const d = await apiFetch<KlineData>(
          `/market/klines?market=${market}${assetType ? `&asset_type=${assetType}` : ""}&symbol=${encodeURIComponent(sym)}&period=${pd}${before ? `&before=${before}` : ""}&limit=100`
        );
        if (before) {
          setBars((prev) => mergeBars(prev, d.bars)); // 翻页合并去重
        } else {
          setBars(d.bars);
        }
        setHasMore(d.has_more);
        setNextBefore(d.next_before);
        setGaps(d.gaps ?? []);
      } catch (e) {
        setErrMsg(e instanceof Error ? e.message : "K线加载失败");
      }
    },
    [market, assetType]
  );

  const selectSymbol = useCallback(
    (sym: string) => {
      setSymbol(sym);
      setDrawings([]); // 产品规则：切换标的后绘图（含水平线）不保留
      pendingRef.current = null;
      setActiveTool(null);
      void loadKlines(sym, period);
      apiFetch<Snapshot>(`/market/snapshot?market=${market}&symbol=${encodeURIComponent(sym)}`)
        .then(setSnapshot)
        .catch(() => setSnapshot(null));
      apiFetch<ContextData>(`/market/context?market=${market}&symbol=${encodeURIComponent(sym)}`)
        .then(setContext)
        .catch(() => setContext(null));
      apiFetch<CloseQuote>(`/market/close-quote?market=${market}&symbol=${encodeURIComponent(sym)}`)
        .then(setQuote)
        .catch(() => setQuote(null));
      apiFetch<IntradayData>(`/market/intraday?market=${market}&symbol=${encodeURIComponent(sym)}`)
        .then(() => undefined)
        .catch(() => undefined);
    },
    [market, assetType, period, loadKlines]
  );

  const changePeriod = (pd: string) => {
    setPeriod(pd);
    setDrawings([]); // 切换周期同样隔离绘图
    if (symbol) void loadKlines(symbol, pd);
  };

  const loadMore = () => {
    if (symbol && nextBefore) void loadKlines(symbol, period, nextBefore);
  };

  const closes = useMemo(() => bars.map((b) => b.close), [bars]);
  const tsList = useMemo(() => bars.map((b) => b.ts), [bars]);
  const priceExt = useMemo(() => {
    const lo = bars.length ? Math.min(...bars.map((b) => b.low)) : 0;
    const hi = bars.length ? Math.max(...bars.map((b) => b.high)) : 1;
    return { lo, hi };
  }, [bars]);

  const mainSeries = useMemo(() => {
    if (mainInd === "EMA") return { lines: [ema(closes, 12)] };
    if (mainInd === "BOLL") {
      const b = boll(closes, 20, 2);
      return { lines: [b.mid, b.upper, b.lower] };
    }
    return { lines: [sma(closes, 5), sma(closes, 10), sma(closes, 20)] };
  }, [mainInd, closes]);


  const subSeries = useMemo(() => {
    if (subInd === "MACD") {
      const m = macd(closes);
      return { lines: [m.dif, m.dea] };
    }
    if (subInd === "RSI") return { lines: [rsi(closes, 14)] };
    if (subInd === "KDJ") {
      const k = kdj(bars);
      return { lines: [k.k, k.d] };
    }
    return { lines: [] };
  }, [subInd, closes, bars]);

  const px = (p: { ts: string; price: number }) => toPixel(p, tsList, priceExt.lo, priceExt.hi, W, H);

  const onChartClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!activeTool || activeTool === "clear" || !symbol) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const n = Math.max(1, tsList.length - 1);
    const idx = Math.min(tsList.length - 1, Math.max(0, Math.round(((x - 30) / (W - 60)) * n)));
    const ts = tsList[idx] ?? "";
    const price =
      priceExt.hi === priceExt.lo
        ? priceExt.lo
        : priceExt.hi - ((y - 10) / (H - 20)) * (priceExt.hi - priceExt.lo);
    const point = { ts, price: Math.round(price * 100) / 100 };
    const spec = TOOLS.find((t) => t.tool === activeTool);
    const need = spec?.clicks ?? 1;
    const pending = [...(pendingRef.current ?? []), point];
    if (pending.length < need) {
      pendingRef.current = pending;
      return;
    }
    pendingRef.current = null;
    const text = activeTool === "text" ? window.prompt("标注文字", "") ?? undefined : undefined;
    if (activeTool !== "text" || text) {
      setDrawings((prev) => [...prev, newDrawing(activeTool as Drawing["tool"], pending, text)]);
    }
    setActiveTool(null);
  };

  const clearDrawings = () => {
    setDrawings([]);
    pendingRef.current = null;
  };

  const filtered = instruments.filter(
    (i) => !keyword || i.symbol.includes(keyword) || i.name.includes(keyword)
  );
  const intradayMode = mode === "intraday";
  const chartBars = bars;

  return (
    <div data-testid="market-page" className="market-page">
      <h2>行情</h2>
      <div className="market-toolbar">
        {MARKET_TABS.map((t) => (
          <button
            key={t.key}
            data-testid={`tab-${t.key}`}
            className={tab === t.key ? "is-active" : ""}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
        <input
          data-testid="instrument-search"
          placeholder="标的检索"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>

      <div className="market-body">
        <ul data-testid="instrument-list" >
          {filtered.map((i) => (
            <li key={i.symbol}>
              <button data-testid={`inst-${i.symbol}`} onClick={() => selectSymbol(i.symbol)}>
                {i.name}（{i.symbol}）
              </button>
            </li>
          ))}
        </ul>

        <section>
          <div className="chart-controls">
            <select data-testid="mode-select" value={mode} onChange={(e) => setMode(e.target.value as "kline" | "intraday")}>
              <option value="kline">K线</option>
              <option value="intraday">分时</option>
            </select>
            <select data-testid="period-select" value={period} onChange={(e) => changePeriod(e.target.value)}>
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {PERIOD_LABEL[p]}
                </option>
              ))}
            </select>
            <select data-testid="main-ind-select" value={mainInd} onChange={(e) => setMainInd(e.target.value)}>
              <option value="MA">MA(5,10,20)</option>
              <option value="EMA">EMA(12)</option>
              <option value="BOLL">BOLL(20,2)</option>
            </select>
            <select data-testid="sub-ind-select" value={subInd} onChange={(e) => setSubInd(e.target.value)}>
              <option value="VOL">VOL</option>
              <option value="MACD">MACD</option>
              <option value="RSI">RSI</option>
              <option value="KDJ">KDJ</option>
            </select>
            <select data-testid="vol-basis-select" value={volBasis} onChange={(e) => setVolBasis(e.target.value as "volume" | "amount")}>
              <option value="volume">量</option>
              <option value="amount">额</option>
            </select>
          </div>

          {gaps.length > 0 && period === "1d" && (
            <div data-testid="gap-hint" role="status">
              数据缺口（休市，不伪造成交量）：{gaps.join("、")}
            </div>
          )}
          {errMsg && <div role="alert">{errMsg}</div>}

          <svg
            data-testid="kline-chart"
            width={W}
            height={H}
            className="chart-canvas"
            onClick={onChartClick}
          >
            {intradayMode ? (
              <polyline
                data-testid="intraday-line"
                fill="none"
                stroke="var(--chart-line)"
                points={bars
                  .map((b) => {
                    const { x, y } = px({ ts: b.ts, price: b.close });
                    return `${x},${y}`;
                  })
                  .join(" ")}
              />
            ) : (
              chartBars.map((b, i) => {
                const x = 30 + (i / Math.max(1, chartBars.length - 1)) * (W - 60);
                const yClose = px({ ts: b.ts, price: b.close }).y;
                const yOpen = px({ ts: b.ts, price: b.open }).y;
                const yHigh = px({ ts: b.ts, price: b.high }).y;
                const yLow = px({ ts: b.ts, price: b.low }).y;
                const up = b.close >= b.open;
                const color = up ? "var(--chart-up)" : "var(--chart-down)";
                const bodyTop = Math.min(yOpen, yClose);
                return (
                  <g key={b.ts} data-testid={`candle-${b.ts}`} data-ts={b.ts} stroke={color} fill={up ? color : "none"}>
                    <line x1={x} y1={yHigh} x2={x} y2={yLow} />
                    <rect x={x - 3} y={bodyTop} width={6} height={Math.max(1, Math.abs(yClose - yOpen))} />
                    {mainSeries.lines.map((line, li) => {
                      const v = line[i];
                      if (v === null || v === undefined || i === 0) return null;
                      const yPrev = px({ ts: tsList[i - 1], price: line[i - 1] as number }).y;
                      const yCur = px({ ts: b.ts, price: v }).y;
                      return (
                        <line key={li} x1={px({ ts: tsList[i - 1], price: line[i - 1] as number }).x} y1={yPrev} x2={x} y2={yCur} stroke={["var(--viz-series-amber)", "var(--viz-series-violet)", "var(--viz-series-sky)"][li % 3]} fill="none" />
                      );
                    })}
                  </g>
                );
              })
            )}
            {/* 绘图覆盖层：存储数据坐标（ts/price），渲染时映射像素 */}
            {drawings.map((d) => (
              <DrawingShape key={d.id} drawing={d} render={px} width={W} height={H} tsList={tsList} />
            ))}
          </svg>

          {!intradayMode && subInd === "VOL" && (
            <svg data-testid="subchart-vol" width={W} height={80} style={{ border: "1px solid #ccc" }}>
              {chartBars.map((b, i) => {
                const maxV = Math.max(...chartBars.map((x) => (volBasis === "volume" ? x.volume : x.amount))) || 1;
                const v = volBasis === "volume" ? b.volume : b.amount;
                const h = (v / maxV) * 70;
                const x = 30 + (i / Math.max(1, chartBars.length - 1)) * (W - 60);
                return <rect key={b.ts} x={x - 3} y={75 - h} width={6} height={h} fill={b.close >= b.open ? "#d03a3a" : "#1a9c48"} />;
              })}
            </svg>
          )}
          {!intradayMode && subInd !== "VOL" && subSeries.lines.length > 0 && (
            <svg data-testid="subchart-ind" width={W} height={80} style={{ border: "1px solid #ccc" }}>
              {subSeries.lines.map((line, li) => (
                <polyline
                  key={li}
                  fill="none"
                  stroke={["var(--viz-series-amber)", "var(--viz-series-violet)", "var(--viz-series-sky)"][li % 3]}
                  points={chartBars
                    .map((_b, i) => {
                      const v = line[i];
                      if (v === null || v === undefined) return "";
                      const lo = Math.min(...(line.filter((x): x is number => x !== null && x !== undefined)));
                      const hi = Math.max(...(line.filter((x): x is number => x !== null && x !== undefined)));
                      const y = hi === lo ? 40 : 70 - ((v - lo) / (hi - lo)) * 60;
                      const x = 30 + (i / Math.max(1, chartBars.length - 1)) * (W - 60);
                      return `${x},${y}`;
                    })
                    .filter(Boolean)
                    .join(" ")}
                />
              ))}
            </svg>
          )}
          <div className="draw-toolbar" data-testid="draw-toolbar">
            {TOOLS.map((t) => (
              <button
                key={t.tool}
                data-testid={`tool-${t.tool}`}
                className={activeTool === t.tool ? "is-active" : ""}
                onClick={() => {
                  setActiveTool(t.tool);
                  pendingRef.current = null;
                }}
              >
                {t.label}
              </button>
            ))}
            <button data-testid="tool-clear" onClick={clearDrawings}>
              清空
            </button>
          </div>
          {hasMore && (
            <button data-testid="load-more" onClick={loadMore}>
              加载更多历史
            </button>
          )}

          {snapshot && (
            <div data-testid="snapshot-card" className="snapshot-card">
              <h3>
                {snapshot.name}（{snapshot.symbol}）
              </h3>
              <div data-testid="snapshot-last">
                最新 {snapshot.last}（{snapshot.change >= 0 ? "+" : ""}
                {snapshot.change} / {snapshot.change_pct ?? "--"}%）
              </div>
              <div>
                开 {snapshot.open} 高 {snapshot.high} 低 {snapshot.low} 昨收 {snapshot.prev_close}
              </div>
              <div>
                量 {snapshot.volume} 额 {snapshot.amount}（{snapshot.trading_day}）
              </div>
              {snapshot.contract && (
                <div data-testid="futures-contract">
                  合约：{snapshot.contract.dominant_id} × {snapshot.contract.contract_multiplier}
                </div>
              )}
            </div>
          )}

          {quote && (
            <div data-testid="quote-panel" className="quote-panel">
              <h3>五档盘口（{quote.quote_time}）</h3>
              <table>
                <tbody>
                  {quote.asks.slice().reverse().map((a) => (
                    <tr key={`a${a.level}`}>
                      <td>卖{a.level}</td>
                      <td>{a.price}</td>
                      <td>{a.volume}</td>
                    </tr>
                  ))}
                  {quote.bids.map((b) => (
                    <tr key={`b${b.level}`}>
                      <td>买{b.level}</td>
                      <td>{b.price}</td>
                      <td>{b.volume}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {context && (
            <div data-testid="context-card" className="context-card">
              <h3>标的信息（数据时间 {context.data_time}）</h3>
              {Object.entries(context.groups).map(([g, items]) => (
                <div key={g} data-testid={`context-group-${g}`}>
                  <b>
                    {{ risk: "风险", event: "事件", money: "资金", position: "持仓" }[g] ?? g}
                  </b>
                  <ul>
                    {items.map((it, idx) => (
                      <li key={idx}>
                        {it.title}：{it.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function DrawingShape({
  drawing,
  render,
  width,
  height,
  tsList,
}: {
  drawing: Drawing;
  render: (p: { ts: string; price: number }) => { x: number; y: number };
  width: number;
  height: number;
  tsList: string[];
}) {
  const pts = drawing.points.map(render);
  if (drawing.tool === "hline") {
    const y = pts[0]?.y ?? 0;
    return (
      <line
        data-testid="drawing"
        data-ts={drawing.points[0]?.ts}
        data-price={drawing.points[0]?.price}
        x1={0}
        y1={y}
        x2={width}
        y2={y}
        stroke="var(--viz-series-amber)"
      />
    );
  }
  if (drawing.tool === "vline") {
    const x = pts[0]?.x ?? 0;
    return (
      <line
        data-testid="drawing"
        data-ts={drawing.points[0]?.ts}
        data-price={drawing.points[0]?.price}
        x1={x}
        y1={0}
        x2={x}
        y2={height}
        stroke="var(--viz-series-amber)"
      />
    );
  }
  if (drawing.tool === "text") {
    return (
      <text
        data-testid="drawing"
        data-ts={drawing.points[0]?.ts}
        data-price={drawing.points[0]?.price}
        x={pts[0]?.x}
        y={pts[0]?.y}
        fill="var(--chart-tick)"
      >
        {drawing.text}
      </text>
    );
  }
  if (drawing.tool === "ray" && pts.length === 2) {
    const [a, b] = pts;
    const t = 10;
    const ex = a.x + (b.x - a.x) * t;
    const ey = a.y + (b.y - a.y) * t;
    return (
      <line data-testid="drawing" data-ts={drawing.points[0]?.ts} data-price={drawing.points[0]?.price} x1={a.x} y1={a.y} x2={ex} y2={ey} stroke="#7b5bd6" />
    );
  }
  if (drawing.tool === "fib" && pts.length === 2) {
    const [a, b] = pts;
    const ratios = [0, 0.236, 0.382, 0.5, 0.618, 1];
    const pa = tsList.length ? a : a;
    void pa;
    return (
      <g data-testid="drawing" data-ts={drawing.points[0]?.ts} data-price={drawing.points[1]?.price}>
        {ratios.map((r) => {
          const y = a.y + (b.y - a.y) * r;
          return <line key={r} x1={Math.min(a.x, b.x)} y1={y} x2={width} y2={y} stroke="var(--chart-up)" strokeDasharray="4 2" />;
        })}
      </g>
    );
  }
  // segment
  return (
    <polyline data-testid="drawing" data-ts={drawing.points[0]?.ts} data-price={drawing.points[0]?.price} points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--chart-line)" />
  );
}
