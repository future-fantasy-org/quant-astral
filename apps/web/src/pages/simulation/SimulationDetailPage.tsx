// 仿真账户详情：控制条（启动/停止/重启/编辑/删除）、交易数据标签组、
// 分钟权益曲线、绩效分析标签、期货保证金/杠杆/敞口、日报导出
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { EChartsOption } from 'echarts';
import { simApi, type SimAccountDetail, type StockFunds, type FuturesFunds, type Position, type SimLog, type SimPerformance, type VersionedStrategy } from '../../lib/simApi';
import { EChart } from '../../components/EChart';
import { InlineNotice, Modal, PageHeader, Pager, StateView } from '../../components/common';
import { apiDownload } from '../../lib/fetchClient';
import { CodeEditor } from '../../components/CodeEditor';
import { fmtMoney, fmtNum, fmtPctSigned, fmtDateTime, trendClass } from '../../lib/format';
import { uiActions } from '../../stores/ui';
import { MARKET_LABEL } from '../../types/api';

type DataTab = 'funds' | 'positions' | 'orders' | 'trades' | 'logs' | 'source';

export function SimulationDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [account, setAccount] = useState<SimAccountDetail | null>(null);
  const [state, setState] = useState<'loading' | 'error' | 'success'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [controlling, setControlling] = useState<string | null>(null);
  const [tab, setTab] = useState<'trading' | 'performance'>('trading');
  const [dataTab, setDataTab] = useState<DataTab>('funds');
  const [perfRange, setPerfRange] = useState<'today' | 'month' | 'year' | 'all'>('all');
  const [editOpen, setEditOpen] = useState(false);

  const load = useCallback(() => {
    setState('loading');
    simApi
      .get(id)
      .then((a) => { setAccount(a); setState('success'); })
      .catch((e) => { setError((e as Error).message); setState('error'); });
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // 运行中账户轮询权威快照
  useEffect(() => {
    if (!account || !['running', 'starting', 'stopping'].includes(account.trading_status)) return;
    const t = window.setInterval(load, 8000);
    return () => window.clearInterval(t);
  }, [account, load]);

  const control = async (action: 'start' | 'stop' | 'restart') => {
    setControlling(action);
    try {
      await simApi.control(id, action);
      uiActions.success(`${action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'}请求已受理`);
      load();
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setControlling(null);
    }
  };

  const remove = async () => {
    if (!account) return;
    const ok = await uiActions.confirm({
      title: `删除仿真账户「${account.name}」`,
      body: '将删除账户、持仓与交易记录（虚拟资金，不涉及真实资金）。此操作不可恢复，与“停止运行”不同。',
      confirmText: '删除账户',
      danger: true,
      confirmName: { label: '账户名称', expect: account.name },
    });
    if (!ok) return;
    try {
      await simApi.delete(id, account.name);
      uiActions.success('账户已删除');
      navigate('/simulation');
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  if (state !== 'success' || !account) {
    return <div className="qa-page"><StateView state={state} error={error} onRetry={load} loadingText="加载账户…" emptyText="账户不存在" /></div>;
  }

  const statusClass = account.trading_status === 'running' ? 'running' : account.trading_status === 'failed' ? 'failed' : 'stopped';
  const statusLabel: Record<string, string> = { running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', failed: '失败', unknown: '状态未知' };

  return (
    <div className="qa-page">
      <PageHeader
        title={account.name}
        desc={`${MARKET_LABEL[account.market]} · 策略「${account.strategy_name}」v${account.version_number} · 初始资金 ${fmtMoney(account.init_cash, 0)}（虚拟）`}
        actions={
          <div className="qa-row" style={{ flexWrap: 'wrap' }}>
            <Link to="/simulation" className="qa-btn qa-btn--sm">← 账户列表</Link>
            {account.trading_status === 'stopped' || account.trading_status === 'failed' ? (
              <button className="qa-btn qa-btn--primary qa-btn--sm" disabled={!!controlling} onClick={() => control('start')}>
                {controlling === 'start' ? '启动中…' : '▶ 启动'}
              </button>
            ) : (
              <button className="qa-btn qa-btn--sm" disabled={!!controlling} onClick={() => control('stop')}>
                {controlling === 'stop' ? '停止中…' : '⏹ 停止'}
              </button>
            )}
            <button className="qa-btn qa-btn--sm" disabled={!!controlling} onClick={() => control('restart')}>↻ 重启</button>
            <button className="qa-btn qa-btn--sm" onClick={() => setEditOpen(true)}>编辑</button>
            <button className="qa-btn qa-btn--danger qa-btn--sm" onClick={remove}>删除账户</button>
          </div>
        }
      />

      <div className="qa-row" style={{ marginBottom: 12 }}>
        <span className={`qa-status qa-status--${statusClass}`}>{statusLabel[account.trading_status] ?? account.trading_status}</span>
        {account.error_message && <span style={{ color: 'var(--qa-danger)', fontSize: 'var(--qa-fs-caption)' }}>{account.error_message}</span>}
        {account.trading_status === 'stopped' && <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>停止后策略不再下单；已有持仓不会自动平仓。</span>}
      </div>

      <div role="tablist" aria-label="主标签" className="qa-row" style={{ marginBottom: 14 }}>
        <button role="tab" aria-selected={tab === 'trading'} className={`qa-btn qa-btn--sm ${tab === 'trading' ? 'qa-btn--primary' : ''}`} onClick={() => setTab('trading')}>交易数据</button>
        <button role="tab" aria-selected={tab === 'performance'} className={`qa-btn qa-btn--sm ${tab === 'performance' ? 'qa-btn--primary' : ''}`} onClick={() => setTab('performance')}>绩效分析</button>
      </div>

      {tab === 'trading' ? (
        <TradingData id={id} market={account.market} dataTab={dataTab} setDataTab={setDataTab} running={account.trading_status === 'running'} />
      ) : (
        <PerformancePanel id={id} range={perfRange} setRange={setPerfRange} />
      )}

      {editOpen && (
        <EditAccountModal account={account} onClose={() => setEditOpen(false)} onSaved={() => { setEditOpen(false); load(); }} />
      )}
    </div>
  );
}

/** 编辑账户：名称 / 同策略其他版本 / 同市场其他有版本策略 */
function EditAccountModal({ account, onClose, onSaved }: { account: SimAccountDetail; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(account.name);
  const [versioned, setVersioned] = useState<VersionedStrategy[]>([]);
  const [strategyId, setStrategyId] = useState(account.strategy_id);
  const [versionId, setVersionId] = useState(account.version_id);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    simApi.versionedPage({ market: account.market }).then((p) => setVersioned(p.items)).catch(() => {});
  }, [account.market]);

  const selected = versioned.find((v) => v.id === strategyId);

  return (
    <Modal
      title="编辑仿真账户"
      onClose={onClose}
      footer={
        <>
          <button className="qa-btn" onClick={onClose}>取消</button>
          <button
            className="qa-btn qa-btn--primary"
            disabled={busy}
            onClick={async () => {
              if (account.trading_status === 'running' && versionId !== account.version_id) {
                uiActions.error('切换版本需先停止账户');
                return;
              }
              setBusy(true);
              try {
                await simApi.patch(account.id, { name: name.trim(), version_id: versionId });
                uiActions.success('账户已更新；切换版本后需重新启动');
                onSaved();
              } catch (e) {
                uiActions.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <InlineNotice kind="info">编辑运行中的账户仅可改名称；切换版本或策略需先停止账户，切换后重新启动。</InlineNotice>
      <div className="qa-field" style={{ marginTop: 12 }}>
        <label htmlFor="edit-name">账户名称</label>
        <input id="edit-name" className="qa-input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="qa-field">
        <label htmlFor="edit-strategy">策略（同市场、有已保存版本）</label>
        <select id="edit-strategy" className="qa-select" value={strategyId} onChange={(e) => { setStrategyId(e.target.value); setVersionId(''); }}>
          {versioned.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </div>
      <div className="qa-field">
        <label htmlFor="edit-version">版本</label>
        <select id="edit-version" className="qa-select" value={versionId} onChange={(e) => setVersionId(e.target.value)}>
          {selected?.versions.map((v) => <option key={v.id} value={v.id}>v{v.version_number} · {v.name}</option>)}
        </select>
      </div>
    </Modal>
  );
}

/** 交易数据标签组：资金/持仓/委托/成交/日志/源码 */
function TradingData({ id, market, dataTab, setDataTab, running }: {
  id: string; market: 'stock' | 'futures'; dataTab: DataTab; setDataTab: (t: DataTab) => void; running: boolean;
}) {
  const tabs: { key: DataTab; label: string }[] = [
    { key: 'funds', label: '资金' },
    { key: 'positions', label: '持仓' },
    { key: 'orders', label: '委托' },
    { key: 'trades', label: '成交' },
    { key: 'logs', label: '日志' },
    { key: 'source', label: '策略源码' },
  ];
  return (
    <div>
      <MinuteEquityCard id={id} />
      <div role="tablist" aria-label="交易数据" className="qa-row" style={{ margin: '14px 0', flexWrap: 'wrap' }}>
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={dataTab === t.key} className={`qa-btn qa-btn--sm ${dataTab === t.key ? 'qa-btn--primary' : ''}`} onClick={() => setDataTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {dataTab === 'funds' && <FundsPanel id={id} market={market} />}
      {dataTab === 'positions' && <PositionsPanel id={id} market={market} />}
      {dataTab === 'orders' && <OrdersPanel id={id} />}
      {dataTab === 'trades' && <TradesPanel id={id} />}
      {dataTab === 'logs' && <LogsPanel id={id} />}
      {dataTab === 'source' && <SourcePanel id={id} />}
      {!running && <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)', marginTop: 8 }}>账户未运行时交易数据为最近一次运行快照。</p>}
    </div>
  );
}

function MinuteEquityCard({ id }: { id: string }) {
  const [bars, setBars] = useState<{ ts: string; equity: number; pnl: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    simApi.minuteCurve(id).then((r) => setBars(r.bars)).catch((e) => setError((e as Error).message));
  }, [id]);
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { trigger: 'axis' },
    grid: { left: 64, right: 16, top: 20, bottom: 26 },
    xAxis: { type: 'category', data: bars?.map((b) => b.ts.slice(11, 16)) ?? [] },
    yAxis: { type: 'value', scale: true },
    series: [{ name: '动态权益', type: 'line', showSymbol: false, data: bars?.map((b) => b.equity) ?? [] }],
  }), [bars]);
  return (
    <div className="qa-card qa-card-pad">
      <strong>分钟权益曲线</strong>
      <StateView state={error ? 'error' : bars ? 'success' : 'loading'} error={error} loadingText="加载分钟权益…">
        {bars && bars.length > 0 ? (
          <>
            <EChart option={option} height={200} ariaLabel="账户分钟权益曲线" />
            <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
              当前权益 {fmtMoney(bars[bars.length - 1]?.equity)} · 最新分钟盈亏 {fmtMoney(bars[bars.length - 1]?.pnl)}
            </p>
          </>
        ) : (
          <p className="qa-muted">尚无分钟权益数据（账户启动后产生）。</p>
        )}
      </StateView>
    </div>
  );
}

function FundsPanel({ id, market }: { id: string; market: 'stock' | 'futures' }) {
  const [funds, setFunds] = useState<StockFunds | FuturesFunds | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    simApi.funds(id).then(setFunds).catch((e) => setError((e as Error).message));
  }, [id]);
  const rows =
    market === 'stock' && funds
      ? [
          ['可用资金', fmtMoney((funds as StockFunds).availableFunds)],
          ['冻结资金', fmtMoney((funds as StockFunds).frozenCapital)],
          ['证券市值', fmtMoney((funds as StockFunds).marketValue)],
          ['总盈亏', fmtMoney((funds as StockFunds).totalProfit)],
          ['总手续费', fmtMoney((funds as StockFunds).totalCommission)],
          ['单位净值', fmtNum((funds as StockFunds).netValue, 4)],
          ['T+1 可卖市值', fmtMoney((funds as StockFunds).t1SellableMarketValue)],
        ]
      : funds
        ? [
            ['可用资金', fmtMoney((funds as FuturesFunds).availableFunds)],
            ['保证金占用', fmtMoney((funds as FuturesFunds).margin)],
            ['保证金占用率', fmtPctSigned((funds as FuturesFunds).marginRatio)],
            ['合约杠杆倍数', fmtNum((funds as FuturesFunds).contractLeverage, 2)],
            ['多头市值', fmtMoney((funds as FuturesFunds).longMarketValue)],
            ['空头市值', fmtMoney((funds as FuturesFunds).shortMarketValue)],
            ['净敞口率', fmtPctSigned((funds as FuturesFunds).netExposureRatio)],
            ['持仓盈亏', fmtMoney((funds as FuturesFunds).holdingPnl)],
          ]
        : [];
  return (
    <StateView state={error ? 'error' : funds ? 'success' : 'loading'} error={error} loadingText="加载资金数据…">
      <div className="qa-metric-grid">
        {rows.map(([label, value]) => (
          <div key={label} className="qa-card qa-metric-card">
            <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{label}</span>
            <strong style={{ fontSize: 'var(--qa-fs-lead)' }}>{value}</strong>
          </div>
        ))}
      </div>
    </StateView>
  );
}

function PositionsPanel({ id, market }: { id: string; market: 'stock' | 'futures' }) {
  const [items, setItems] = useState<Position[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    simApi.positions(id).then((r) => setItems(r.items)).catch((e) => setError((e as Error).message));
  }, [id]);
  return (
    <StateView state={error ? 'error' : items ? 'success' : 'loading'} error={error} loadingText="加载持仓…">
      {items && items.length > 0 ? (
        <div className="qa-table-wrap">
          <table className="qa-table" aria-label="持仓明细">
            <thead>
              <tr>
                {market === 'futures' && <th>方向</th>}
                <th>证券/合约</th><th>总持仓</th><th>可卖/可平</th><th>今仓</th><th>昨仓</th><th>冻结</th><th>成本价</th><th>最新价</th><th>市值</th><th>浮动盈亏</th>
                {market === 'futures' && <><th>保证金</th><th>持仓盈亏</th></>}
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.symbol}>
                  {market === 'futures' && <td>{p.direction === 'long' ? '多' : '空'}</td>}
                  <td className="qa-mono">{p.symbol}</td>
                  <td>{p.volume}</td><td>{p.sellable}</td><td>{p.tdPosition}</td><td>{p.ydPosition}</td><td>{p.frozenPosition}</td>
                  <td>{fmtNum(p.costPrice)}</td><td>{fmtNum(p.lastPrice)}</td><td>{fmtMoney(p.marketValue)}</td>
                  <td className={trendClass(p.floatPnl)}>{fmtMoney(p.floatPnl)}</td>
                  {market === 'futures' && <><td>{fmtMoney(p.margin ?? NaN)}</td><td className={trendClass(p.holdPnl)}>{fmtMoney(p.holdPnl ?? NaN)}</td></>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="qa-muted">当前无持仓。停止运行不会自动平仓。</p>
      )}
    </StateView>
  );
}

function OrdersPanel({ id }: { id: string }) {
  const [scope, setScope] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ items: { id: string; symbol: string; side: string; offset?: string; price: number; orderedQty: number; filledQty: number; status: string; ts: string }[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    simApi.orders(id, { scope: scope || undefined, skip: offset, count: 20 }).then(setData).catch((e) => setError((e as Error).message));
  }, [id, scope, offset]);
  useEffect(() => { load(); }, [load]);
  return (
    <StateView state={error ? 'error' : data ? 'success' : 'loading'} error={error} onRetry={load} loadingText="加载委托…">
      <div className="qa-row" style={{ marginBottom: 8 }}>
        <select className="qa-select" style={{ width: 'auto' }} value={scope} aria-label="委托状态筛选" onChange={(e) => { setScope(e.target.value); setOffset(0); }}>
          <option value="">全部状态</option>
          <option value="pending">待成交</option>
          <option value="filled">已成交</option>
          <option value="cancelled">已取消</option>
        </select>
      </div>
      {data && data.items.length > 0 ? (
        <>
          <div className="qa-table-wrap">
            <table className="qa-table" aria-label="委托记录">
              <thead><tr><th>订单号</th><th>标的</th><th>方向</th><th>开平</th><th>委托价</th><th>委托量</th><th>已成交</th><th>状态</th><th>时间</th></tr></thead>
              <tbody>
                {data.items.map((o) => (
                  <tr key={o.id}>
                    <td className="qa-mono">{o.id.slice(0, 10)}</td>
                    <td className="qa-mono">{o.symbol}</td>
                    <td className={o.side === 'buy' ? 'qa-num--up' : 'qa-num--down'}>{o.side === 'buy' ? '买 B' : '卖 S'}</td>
                    <td>{o.offset === 'open' ? '开仓' : o.offset === 'close' ? '平仓' : '—'}</td>
                    <td>{fmtNum(o.price)}</td><td>{o.orderedQty}</td><td>{o.filledQty}</td>
                    <td>{o.status}</td><td>{fmtDateTime(o.ts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager offset={offset} limit={20} total={data.total} onChange={setOffset} />
        </>
      ) : (
        <p className="qa-muted">暂无委托记录。</p>
      )}
    </StateView>
  );
}

function TradesPanel({ id }: { id: string }) {
  const [scope, setScope] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ items: { id: string; order_id: string; symbol: string; side: string; offset?: string; price: number; qty: number; amount: number; fee: number; close_pnl?: number; ts: string }[]; total: number } | null>(null);
  const load = useCallback(() => {
    simApi.trades(id, { scope: scope || undefined, skip: offset, count: 20 }).then(setData).catch(() => setData({ items: [], total: 0 }));
  }, [id, scope, offset]);
  useEffect(() => { load(); }, [load]);
  return (
    <StateView state={data ? 'success' : 'loading'} loadingText="加载成交…">
      <div className="qa-row" style={{ marginBottom: 8 }}>
        <select className="qa-select" style={{ width: 'auto' }} value={scope} aria-label="成交筛选" onChange={(e) => { setScope(e.target.value); setOffset(0); }}>
          <option value="">全部</option>
          <option value="buy">仅买入</option>
          <option value="sell">仅卖出</option>
        </select>
      </div>
      {data && data.items.length > 0 ? (
        <>
          <div className="qa-table-wrap">
            <table className="qa-table" aria-label="成交记录">
              <thead><tr><th>成交号</th><th>关联订单</th><th>标的</th><th>方向</th><th>开平</th><th>成交价</th><th>数量</th><th>金额</th><th>手续费</th><th>平仓盈亏</th><th>时间</th></tr></thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id}>
                    <td className="qa-mono">{t.id.slice(0, 10)}</td>
                    <td className="qa-mono">{t.order_id.slice(0, 10)}</td>
                    <td className="qa-mono">{t.symbol}</td>
                    <td className={t.side === 'buy' ? 'qa-num--up' : 'qa-num--down'}>{t.side === 'buy' ? '买 B' : '卖 S'}</td>
                    <td>{t.offset === 'open' ? '开仓' : t.offset === 'close' ? '平仓' : '—'}</td>
                    <td>{fmtNum(t.price)}</td><td>{t.qty}</td><td>{fmtMoney(t.amount)}</td><td>{fmtMoney(t.fee)}</td>
                    <td className={trendClass(t.close_pnl)}>{t.close_pnl != null ? fmtMoney(t.close_pnl) : '—'}</td>
                    <td>{fmtDateTime(t.ts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager offset={offset} limit={20} total={data.total} onChange={setOffset} />
        </>
      ) : (
        <p className="qa-muted">暂无成交记录。</p>
      )}
    </StateView>
  );
}

function LogsPanel({ id }: { id: string }) {
  const [level, setLevel] = useState('');
  const [logs, setLogs] = useState<SimLog[] | null>(null);
  const [q, setQ] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const load = useCallback(() => {
    simApi.logs(id, { level: level || undefined, count: 200 }).then((p) => setLogs(p.items)).catch(() => setLogs([]));
  }, [id, level]);
  useEffect(() => { load(); }, [load]);
  const filtered = logs?.filter((l) => !q || l.message.includes(q)) ?? [];
  return (
    <div>
      <div className="qa-row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
        <select className="qa-select" style={{ width: 'auto' }} value={level} aria-label="日志级别" onChange={(e) => setLevel(e.target.value)}>
          <option value="">全部级别</option><option value="info">info</option><option value="warning">warning</option><option value="error">error</option>
        </select>
        <input className="qa-input" style={{ maxWidth: 200 }} placeholder="内容筛选" value={q} aria-label="日志内容筛选" onChange={(e) => setQ(e.target.value)} />
        <span className="qa-grow" />
        <input className="qa-input qa-mono" style={{ maxWidth: 130 }} placeholder="起始 20260101" aria-label="下载起始日期" onChange={(e) => setStart(e.target.value)} />
        <input className="qa-input qa-mono" style={{ maxWidth: 130 }} placeholder="结束 20260131" aria-label="下载结束日期" onChange={(e) => setEnd(e.target.value)} />
        <button className="qa-btn qa-btn--sm" disabled={!start || !end} onClick={() => void apiDownload(simApi.logsDownloadUrl(id, start, end), `sim-${id}-logs-${start}-${end}.log`)}>
          下载日志
        </button>
      </div>
      <div className="qa-table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
        <table className="qa-table" aria-label="运行日志">
          <thead><tr><th>时间</th><th>级别</th><th>内容</th></tr></thead>
          <tbody>
            {filtered.map((l, i) => (
              <tr key={i}>
                <td>{fmtDateTime(l.ts)}</td>
                <td className={l.level === 'error' ? 'qa-num--down' : ''}>{l.level}</td>
                <td style={{ whiteSpace: 'normal' }}>{l.message}</td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={3} style={{ textAlign: 'center', padding: 20 }}>暂无日志</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>下载按所选时间范围导出全部日志，不受当前筛选条件影响。</p>
    </div>
  );
}

function SourcePanel({ id }: { id: string }) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    simApi.source(id).then((r) => setCode(r.code)).catch((e) => setError((e as Error).message));
  }, [id]);
  return (
    <StateView state={error ? 'error' : code !== null ? 'success' : 'loading'} error={error} loadingText="加载策略源码…">
      {code !== null ? <CodeEditor value={code} readOnly ariaLabel="账户运行的冻结版本源码" /> : null}
    </StateView>
  );
}

/** 绩效分析：区间切换 + 各分析视图 + 样本不足解释 */
function PerformancePanel({ id, range, setRange }: { id: string; range: 'today' | 'month' | 'year' | 'all'; setRange: (r: 'today' | 'month' | 'year' | 'all') => void }) {
  const [perf, setPerf] = useState<SimPerformance | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setPerf(null);
    simApi.performance(id, range).then(setPerf).catch((e) => setError((e as Error).message));
  }, [id, range]);

  const kv = (obj: Record<string, number | null> | undefined) =>
    obj ? Object.entries(obj).map(([k, v]) => [k, v === null ? '不可得' : fmtNum(v)] as const) : [];

  return (
    <div>
      <div className="qa-row qa-row--between" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <div role="tablist" aria-label="区间切换" className="qa-row">
          {(['today', 'month', 'year', 'all'] as const).map((r) => (
            <button key={r} role="tab" aria-selected={range === r} className={`qa-btn qa-btn--sm ${range === r ? 'qa-btn--primary' : ''}`} onClick={() => setRange(r)}>
              {{ today: '今日', month: '本月', year: '今年', all: '成立以来' }[r]}
            </button>
          ))}
        </div>
        <button className="qa-btn qa-btn--sm" onClick={() => void apiDownload(simApi.dailyReportUrl(id), `sim-${id}-daily.xlsx`)}>
          导出日报（xlsx）
        </button>
      </div>

      <StateView state={error ? 'error' : perf ? 'success' : 'loading'} error={error} loadingText="加载绩效分析…">
        {perf && (
          <>
            {perf.insufficient_reason && (
              <InlineNotice kind="warning">样本不足：{perf.insufficient_reason}（相关指标显示为不可得；日收益依赖交易日结算刷新）</InlineNotice>
            )}
            {perf.equity_curve.length === 0 && !perf.insufficient_reason && (
              <InlineNotice kind="info">尚无日报记录：日报导出将为空表（无日度记录可导出）。</InlineNotice>
            )}
            <PerfSection title="净值与回撤" perf={perf} />
            <KvCards title="风险调整收益（成立以来口径）" rows={kv(perf.risk_adjusted)} />
            <KvCards title="交易质量" rows={kv(perf.trade_quality)} />
            <KvCards title="执行质量" rows={kv(perf.execution_quality)} />
            <MonthlyHeat perf={perf} />
            <KvTable title="标的/品种归因" rows={perf.symbol_attribution.map((s) => [s.symbol, fmtMoney(s.pnl)] as const)} />
          </>
        )}
      </StateView>
    </div>
  );
}

function PerfSection({ title, perf }: { title: string; perf: SimPerformance }) {
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { trigger: 'axis' },
    legend: { data: ['净值', '回撤'] },
    grid: { left: 56, right: 56, top: 32, bottom: 26 },
    xAxis: { type: 'category', data: perf.equity_curve.map((e) => e.ts.slice(0, 10)) },
    yAxis: [{ type: 'value', scale: true }, { type: 'value' }],
    series: [
      { name: '净值', type: 'line', showSymbol: false, data: perf.equity_curve.map((e) => e.equity) },
      { name: '回撤', type: 'line', yAxisIndex: 1, showSymbol: false, data: perf.drawdown.map((d) => d.value) },
    ],
  }), [perf]);
  return (
    <details open className="qa-card qa-card-pad" style={{ marginBottom: 12 }}>
      <summary>{title}</summary>
      <EChart option={option} height={240} ariaLabel="净值与回撤曲线" />
    </details>
  );
}

function KvCards({ title, rows }: { title: string; rows: readonly (readonly [string, string])[] }) {
  return (
    <details open className="qa-card qa-card-pad" style={{ marginBottom: 12 }}>
      <summary>{title}</summary>
      {rows.length === 0 ? (
        <p className="qa-muted">数据不可得（样本不足或无交易）。</p>
      ) : (
        <div className="qa-metric-grid">
          {rows.map(([k, v]) => (
            <div key={k} className="qa-card qa-metric-card">
              <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{k}</span>
              <strong style={{ fontSize: 'var(--qa-fs-lead)' }}>{v}</strong>
            </div>
          ))}
        </div>
      )}
    </details>
  );
}

function KvTable({ title, rows }: { title: string; rows: readonly (readonly [string, string])[] }) {
  return (
    <details className="qa-card qa-card-pad" style={{ marginBottom: 12 }}>
      <summary>{title}</summary>
      <div className="qa-table-wrap">
        <table className="qa-table" aria-label={title}>
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}><th scope="row" className="qa-mono">{k}</th><td>{v}</td></tr>
            ))}
            {rows.length === 0 && <tr><td style={{ textAlign: 'center', padding: 16 }}>暂无数据</td></tr>}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** 月度收益热力（表格文本替代） */
function MonthlyHeat({ perf }: { perf: SimPerformance }) {
  if (perf.monthly_returns.length === 0) return null;
  return (
    <details className="qa-card qa-card-pad" style={{ marginBottom: 12 }}>
      <summary>月度收益热力</summary>
      <div className="qa-table-wrap">
        <table className="qa-table" aria-label="月度收益">
          <thead><tr><th>月份</th><th>收益</th></tr></thead>
          <tbody>
            {perf.monthly_returns.map((m) => (
              <tr key={m.month}>
                <td>{m.month}</td>
                <td className={trendClass(m.value)}>{fmtPctSigned(m.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
