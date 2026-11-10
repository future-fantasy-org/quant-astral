import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { apiDownloadFull, apiFetch, apiFetchFull, apiPage } from "../api/client";

const TRADE_BASE = "/pandaApi/poc/trade/simulation-accounts";

interface SimulationBinding {
  id: number;
  name: string;
  strategy_id: number;
  strategy_name: string | null;
  version_id: number;
  version_number: number | null;
  market: string;
  init_cash: number;
  status: string;
  error: string | null;
  audit: { action: string; at: string; old_version_id?: number; new_version_id?: number }[];
}

interface TradeAccountInfo {
  simulationAccountId: number;
  market: string;
  accountName: string;
  strategyName: string | null;
  status: string;
  errorMessage: string | null;
}

type Funds = Record<string, number | string | null>;

interface PositionItem {
  symbol: string;
  direction?: string;
  volume: number;
  sellable: number;
  closeable?: number;
  tdPosition: number;
  ydPosition: number;
  frozenPosition: number;
  costPrice: number;
  lastPrice: number;
  marketValue: number;
  floatPnl: number;
  margin?: number;
}

interface OrderItem {
  orderId: number;
  symbol: string;
  direction: string;
  offset: string;
  quantity: number;
  filledQuantity: number;
  status: string;
  price: number;
  dateTime: string;
}

interface TradeItem {
  tradeId: number;
  orderId: number;
  symbol: string;
  direction: string;
  offset: string;
  price: number;
  quantity: number;
  amount: number;
  fee: number;
  closePnl: number;
  dateTime: string;
}

interface LogItem {
  ts: string;
  level: string;
  text: string;
}

interface Performance {
  range: string;
  totalReturn: number | null;
  annualReturn: number | null;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  maxDrawdown: number | null;
  maxDrawdownRate: number | null;
  netValue: number;
  insufficiency: string[];
  curve: { ts: string; equity: number }[];
  monthly: { month: string; return: number | null }[];
  attribution: Record<string, number | string>[];
}

const STATUS_LABEL: Record<string, string> = {
  stopped: "已停止",
  starting: "启动中",
  running: "运行中",
  stopping: "停止中",
  failed: "失败",
  unknown: "状态未知",
};

const TABS = ["持仓", "委托", "成交", "日志", "源码", "绩效"] as const;

/** 仿真盘详情：总览（资金卡自适应股票/期货字段集）+ 控制 + 交易数据页签。 */
export function SimulationDetailPage() {
  const { id } = useParams();
  const accountId = Number(id);
  const [binding, setBinding] = useState<SimulationBinding | null>(null);
  const [tradeInfo, setTradeInfo] = useState<TradeAccountInfo | null>(null);
  const [funds, setFunds] = useState<Funds | null>(null);
  const [positions, setPositions] = useState<PositionItem[]>([]);
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [orderSymbol, setOrderSymbol] = useState("");
  const [orderStatus, setOrderStatus] = useState("");
  const [trades, setTrades] = useState<TradeItem[]>([]);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [logLevel, setLogLevel] = useState("");
  const [logDate, setLogDate] = useState("");
  const [sourceCode, setSourceCode] = useState("");
  const [performance, setPerformance] = useState<Performance | null>(null);
  const [range, setRange] = useState<"today" | "month" | "year" | "inception">("inception");
  const [minuteCurve, setMinuteCurve] = useState<{ time: string; equity: number }[]>([]);
  const [tab, setTab] = useState<(typeof TABS)[number]>("持仓");
  const [message, setMessage] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [newVersionId, setNewVersionId] = useState("");
  const [versions, setVersions] = useState<{ id: number; version_number: number; name: string }[]>([]);

  const refresh = useCallback(async () => {
    const b = await apiFetch<SimulationBinding>(`/simulation-accounts/${accountId}`);
    setBinding(b);
    try {
      const info = await apiFetchFull<TradeAccountInfo>(`${TRADE_BASE}/${accountId}/`);
      setTradeInfo(info);
      setFunds(await apiFetchFull<Funds>(`${TRADE_BASE}/${accountId}/funds`));
    } catch {
      // 交易侧不可用：不根据绑定记录推测运行状态
      setTradeInfo({
        simulationAccountId: accountId,
        market: b.market,
        accountName: b.name,
        strategyName: b.strategy_name,
        status: "unknown",
        errorMessage: "交易侧暂不可用",
      });
    }
  }, [accountId]);

  useEffect(() => {
    void refresh().catch(() => undefined);
    const timer = window.setInterval(() => void refresh().catch(() => undefined), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const status = tradeInfo?.status ?? "unknown";

  const loadTab = useCallback(
    async (which: string) => {
      if (which === "持仓") {
        const d = await apiFetchFull<{ items: PositionItem[] }>(`${TRADE_BASE}/${accountId}/positions`);
        setPositions(d.items);
      } else if (which === "委托") {
        const qs = new URLSearchParams();
        if (orderSymbol) qs.set("symbol", orderSymbol);
        if (orderStatus) qs.set("status", orderStatus);
        const d = await apiFetchFull<{ items: OrderItem[] }>(
          `${TRADE_BASE}/${accountId}/orders?${qs.toString()}`
        );
        setOrders(d.items);
      } else if (which === "成交") {
        const d = await apiFetchFull<{ items: TradeItem[] }>(`${TRADE_BASE}/${accountId}/trades`);
        setTrades(d.items);
      } else if (which === "日志") {
        const qs = new URLSearchParams();
        if (logLevel) qs.set("level", logLevel);
        if (logDate) qs.set("date", logDate);
        const d = await apiFetchFull<{ items: LogItem[] }>(
          `${TRADE_BASE}/${accountId}/logs?${qs.toString()}`
        );
        setLogs(d.items);
      } else if (which === "源码") {
        const d = await apiFetchFull<{ code: string }>(`${TRADE_BASE}/${accountId}/source-code`);
        setSourceCode(d.code);
      } else if (which === "绩效") {
        setPerformance(await apiFetchFull<Performance>(`${TRADE_BASE}/${accountId}/performance?range=${range}`));
        const c = await apiFetchFull<{ items: { time: string; equity: number }[] }>(
          `${TRADE_BASE}/${accountId}/curves/minute`
        );
        setMinuteCurve(c.items);
      }
    },
    [accountId, orderSymbol, orderStatus, logLevel, logDate, range]
  );

  useEffect(() => {
    void loadTab(tab).catch(() => undefined);
  }, [tab, loadTab]);

  const control = async (action: "start" | "stop" | "restart") => {
    setMessage("");
    try {
      await apiFetch(`/simulation-accounts/${accountId}/${action}`, { method: "POST" });
      await refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "操作失败");
    }
  };

  const openEdit = async () => {
    setEditOpen(true);
    if (binding) {
      const d = await apiPage<{ id: number; version_number: number; name: string }>(
        `/strategy/${binding.strategy_id}/versions`,
        { limit: 100 }
      );
      setVersions(d.items);
    }
  };

  const applyVersion = async () => {
    if (!window.confirm("切换版本后需重新启动，确认切换？")) return;
    try {
      await apiFetch(`/simulation-accounts/${accountId}`, {
        method: "PATCH",
        body: JSON.stringify({ version_id: Number(newVersionId) }),
      });
      setEditOpen(false);
      await refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "版本切换失败");
    }
  };

  if (!binding) return <div data-testid="simulation-detail-loading">加载中…</div>;

  const isFutures = binding.market === "futures";

  return (
    <div data-testid="simulation-detail">
      <h2>{binding.name || `仿真盘 #${binding.id}`}</h2>
      <p data-testid="detail-status">
        状态：<span className={`badge badge-${status}`}>{STATUS_LABEL[status] ?? status}</span>
        {tradeInfo?.errorMessage && <span>（{tradeInfo.errorMessage}）</span>}
      </p>
      <p>
        绑定策略：{binding.strategy_name} · 版本 v{binding.version_number} · 市场：
        {isFutures ? "期货" : "股票"} · 初始资金：{binding.init_cash}
      </p>
      <button data-testid="btn-start" onClick={() => void control("start")}>
        启动
      </button>
      <button data-testid="btn-stop" onClick={() => void control("stop")}>
        停止
      </button>
      <button data-testid="btn-restart" onClick={() => void control("restart")}>
        重启
      </button>
      <button data-testid="btn-edit" onClick={() => void openEdit()}>
        编辑
      </button>
      <button
        data-testid="btn-daily-report"
        onClick={() => void apiDownloadFull(`${TRADE_BASE}/${accountId}/daily-report.xlsx`, `sim-${accountId}-daily-report.xlsx`)}
      >
        下载日报
      </button>
      {message && <p data-testid="detail-message">{message}</p>}
      {editOpen && (
        <section data-testid="edit-panel">
          <label>
            切换版本（须停止状态）
            <select
              data-testid="edit-version"
              value={newVersionId}
              onChange={(e) => setNewVersionId(e.target.value)}
            >
              <option value="">请选择</option>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version_number} · {v.name}
                </option>
              ))}
            </select>
          </label>
          <button data-testid="edit-apply" onClick={() => void applyVersion()}>
            确认切换
          </button>
        </section>
      )}

      <section data-testid="funds-card">
        {isFutures ? (
          <div data-testid="funds-futures">
            <div>动态权益：{String(funds?.equity ?? "-")}</div>
            <div>可用资金：{String(funds?.availableFunds ?? "-")}</div>
            <div>保证金占用：{String(funds?.margin ?? "-")}</div>
            <div>保证金占用率：{String(funds?.marginRatio ?? "-")}</div>
            <div>杠杆倍数：{String(funds?.contractLeverage ?? "-")}</div>
            <div>多仓市值：{String(funds?.longMarketValue ?? "-")}</div>
            <div>空仓市值：{String(funds?.shortMarketValue ?? "-")}</div>
            <div>净敞口率：{String(funds?.netExposureRatio ?? "-")}</div>
            <div>持仓盈亏：{String(funds?.holdingPnl ?? "-")}</div>
          </div>
        ) : (
          <div data-testid="funds-stock">
            <div>净值：{String(funds?.netValue ?? "-")}</div>
            <div>可用资金：{String(funds?.availableFunds ?? "-")}</div>
            <div>市值：{String(funds?.marketValue ?? "-")}</div>
            <div>累计收益：{String(funds?.totalProfit ?? "-")}</div>
            <div>手续费合计：{String(funds?.totalCommission ?? "-")}</div>
            <div>可卖市值（T+1）：{String(funds?.t1SellableMarketValue ?? "-")}</div>
          </div>
        )}
      </section>

      <nav>
        {TABS.map((t) => (
          <button key={t} data-testid={`tab-${t}`} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>

      {tab === "持仓" && (
        <table data-testid="positions-table">
          <thead>
            <tr>
              <th>标的</th>
              {isFutures && <th>方向</th>}
              <th>总量</th>
              <th>{isFutures ? "可平" : "可卖"}</th>
              <th>今仓</th>
              <th>昨仓</th>
              <th>冻结</th>
              <th>成本</th>
              <th>最新</th>
              <th>市值</th>
              <th>浮动盈亏</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => (
              <tr key={p.symbol + (p.direction ?? "")}>
                <td>{p.symbol}</td>
                {isFutures && <td>{p.direction === "long" ? "多" : "空"}</td>}
                <td>{p.volume}</td>
                <td>{isFutures ? (p.closeable ?? p.sellable) : p.sellable}</td>
                <td>{p.tdPosition}</td>
                <td>{p.ydPosition}</td>
                <td>{p.frozenPosition}</td>
                <td>{p.costPrice}</td>
                <td>{p.lastPrice}</td>
                <td>{p.marketValue}</td>
                <td>{p.floatPnl}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === "委托" && (
        <>
          <div>
            <input
              data-testid="order-symbol-filter"
              placeholder="标的筛选"
              value={orderSymbol}
              onChange={(e) => setOrderSymbol(e.target.value)}
            />
            <select
              data-testid="order-status-filter"
              value={orderStatus}
              onChange={(e) => setOrderStatus(e.target.value)}
            >
              <option value="">全部状态</option>
              <option value="pending">待成交</option>
              <option value="filled">已成交</option>
              <option value="cancelled">已撤销</option>
              <option value="rejected">已拒绝</option>
            </select>
            <button data-testid="order-filter-apply" onClick={() => void loadTab("委托")}>
              筛选
            </button>
          </div>
          <table data-testid="orders-table">
            <thead>
              <tr>
                <th>订单号</th>
                <th>标的</th>
                <th>方向</th>
                <th>开平</th>
                <th>委托量</th>
                <th>已成交</th>
                <th>状态</th>
                <th>价格</th>
                <th>时间</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.orderId}>
                  <td>{o.orderId}</td>
                  <td>{o.symbol}</td>
                  <td>{o.direction === "buy" ? "买" : "卖"}</td>
                  <td>{o.offset === "open" ? "开" : "平"}</td>
                  <td>{o.quantity}</td>
                  <td>{o.filledQuantity}</td>
                  <td>{o.status}</td>
                  <td>{o.price}</td>
                  <td>{o.dateTime}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === "成交" && (
        <table data-testid="trades-table">
          <thead>
            <tr>
              <th>成交号</th>
              <th>订单号</th>
              <th>标的</th>
              <th>方向</th>
              <th>开平</th>
              <th>价格</th>
              <th>数量</th>
              <th>金额</th>
              <th>手续费</th>
              <th>平仓盈亏</th>
              <th>时间</th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => (
              <tr key={t.tradeId}>
                <td>{t.tradeId}</td>
                <td>{t.orderId}</td>
                <td>{t.symbol}</td>
                <td>{t.direction === "buy" ? "买" : "卖"}</td>
                <td>{t.offset === "open" ? "开" : "平"}</td>
                <td>{t.price}</td>
                <td>{t.quantity}</td>
                <td>{t.amount}</td>
                <td>{t.fee}</td>
                <td>{t.closePnl}</td>
                <td>{t.dateTime}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === "日志" && (
        <>
          <div>
            <select
              data-testid="log-level-filter"
              value={logLevel}
              onChange={(e) => setLogLevel(e.target.value)}
            >
              <option value="">全部级别</option>
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
            <input
              data-testid="log-date-filter"
              placeholder="日期 YYYYMMDD"
              value={logDate}
              onChange={(e) => setLogDate(e.target.value)}
            />
            <button data-testid="log-filter-apply" onClick={() => void loadTab("日志")}>
              筛选
            </button>
            <button
              data-testid="log-download"
              onClick={() => void apiDownloadFull(`${TRADE_BASE}/${accountId}/logs/download`, `sim-${accountId}-logs.txt`)}
            >
              下载
            </button>
          </div>
          <table data-testid="logs-table">
            <tbody>
              {logs.map((l, i) => (
                <tr key={i}>
                  <td>{l.ts}</td>
                  <td>{l.level}</td>
                  <td>{l.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === "源码" && (
        <pre data-testid="source-code">{sourceCode}</pre>
      )}

      {tab === "绩效" && (
        <div data-testid="performance-panel">
          <div>
            {(["today", "month", "year", "inception"] as const).map((r) => (
              <button
                key={r}
                data-testid={`range-${r}`}
                onClick={() => {
                  setRange(r);
                }}
              >
                {r === "today" ? "今日" : r === "month" ? "本月" : r === "year" ? "今年" : "成立以来"}
              </button>
            ))}
          </div>
          {performance && (
            <>
              <div>净值：{performance.netValue}</div>
              <div>累计收益：{String(performance.totalReturn ?? "不可得")}</div>
              <div>年化：{String(performance.annualReturn ?? "不可得")}</div>
              <div>夏普：{String(performance.sharpe ?? "不可得")}</div>
              <div>索提诺：{String(performance.sortino ?? "不可得")}</div>
              <div>卡玛：{String(performance.calmar ?? "不可得")}</div>
              <div>最大回撤：{String(performance.maxDrawdown ?? "不可得")}</div>
              {performance.insufficiency.length > 0 && (
                <p data-testid="insufficiency">{performance.insufficiency.join("；")}</p>
              )}
              <svg data-testid="minute-curve" width="600" height="120">
                {minuteCurve.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="var(--chart-line)"
                    points={minuteCurve
                      .map((p, i) => `${(i / (minuteCurve.length - 1)) * 580 + 10},${110 - (p.equity / Math.max(...minuteCurve.map((q) => q.equity))) * 90}`)
                      .join(" ")}
                  />
                )}
              </svg>
              <table data-testid="monthly-table">
                <tbody>
                  {performance.monthly.map((m) => (
                    <tr key={m.month}>
                      <td>{m.month}</td>
                      <td>{String(m.return ?? "不可得")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table data-testid="attribution-table">
                <thead>
                  <tr>
                    <th>标的</th>
                    <th>已实现</th>
                    <th>浮动</th>
                    <th>手续费</th>
                    <th>净贡献</th>
                  </tr>
                </thead>
                <tbody>
                  {performance.attribution.map((a) => (
                    <tr key={String(a["net"]) + String(a["realized"])}>
                      <td>{String(a["symbol"] ?? "-")}</td>
                      <td>{String(a["realized"])}</td>
                      <td>{String(a["unrealized"])}</td>
                      <td>{String(a["fee"])}</td>
                      <td>{String(a["net"])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}
