// 运行类共享组件：校验徽标、运行进度（SSE progress）、指标卡组、
// 净值曲线、交易时间线、日志查看器、版本历史
import { useEffect, useMemo, useState } from 'react';
import { EChart } from './EChart';
import type { EChartsOption } from 'echarts';
import { SseClient } from '../lib/sse';
import { authStore } from '../stores/auth';
import type { RunMetrics, StrategyRunDetail, Trade, ValidateError, VersionSummary } from '../lib/strategyApi';
import { fmtPct, fmtNum, fmtMoney, fmtDateTime, fmtCompactDate } from '../lib/format';
import { Modal, Pager, StateView, InlineNotice } from './common';
import { RUN_STATUS_LABEL, type RunStatus } from '../types/api';
import { marketApi } from '../lib/marketApi';
import { uiActions } from '../stores/ui';

/** 校验状态徽标：通过/未通过/校验中 */
export function ValidationBadge({ state, errorCount }: { state: 'idle' | 'checking' | 'ok' | 'failed'; errorCount?: number }) {
  if (state === 'checking') return <span className="qa-status qa-status--queued">⟳ 校验中…</span>;
  if (state === 'ok') return <span className="qa-status qa-status--succeeded">✓ 校验通过</span>;
  if (state === 'failed') return <span className="qa-status qa-status--failed">✕ 校验未通过{errorCount ? `（${errorCount} 处）` : ''}</span>;
  return <span className="qa-badge">未校验</span>;
}

export function ValidationErrors({ errors }: { errors: ValidateError[] }) {
  if (errors.length === 0) return null;
  return (
    <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 'var(--qa-fs-caption)', color: 'var(--qa-danger)' }}>
      {errors.map((e, i) => (
        <li key={i}>
          [{e.category}] {e.message}
          {e.line ? `（第 ${e.line} 行${e.col ? `:${e.col}` : ''}）` : ''}
        </li>
      ))}
    </ul>
  );
}

/** 回测/分析运行进度：SSE progress 事件投影 */
export function RunProgress({
  runId,
  streamUrl,
  status,
  onCancel,
  startedAt,
}: {
  runId: string;
  streamUrl: string;
  status: RunStatus;
  onCancel?: () => void;
  startedAt?: string;
}) {
  const [progress, setProgress] = useState<{ stage: string; percent: number | null; message: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (['succeeded', 'failed', 'cancelled'].includes(status)) return;
    const sse = new SseClient({
      url: streamUrl,
      token: authStore.getState().token ?? undefined,
      onEvent: (ev) => {
        if (ev.type === 'progress' && ev.data) {
          setProgress({ stage: ev.data.stage, percent: ev.data.percent ?? null, message: ev.data.message ?? '' });
        }
      },
    });
    sse.start();
    return () => sse.close();
  }, [runId, streamUrl, status]);

  useEffect(() => {
    if (['succeeded', 'failed', 'cancelled'].includes(status)) return;
    const base = startedAt ? new Date(startedAt).getTime() : Date.now();
    const t = window.setInterval(() => setElapsed(Date.now() - base), 500);
    return () => window.clearInterval(t);
  }, [status, startedAt]);

  const STAGE_LABEL: Record<string, string> = {
    loading_data: '加载行情数据',
    running: '逐 bar 执行策略',
    calculating: '计算指标',
    archiving: '归档结果',
  };
  const running = !['succeeded', 'failed', 'cancelled'].includes(status);

  return (
    <div className="qa-card qa-card-pad" style={{ marginBottom: 12 }} aria-label="运行进度">
      <div className="qa-row qa-row--between">
        <span className={`qa-status qa-status--${status}`}>{RUN_STATUS_LABEL[status] ?? status}</span>
        {running && (
          <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
            已耗时 {Math.floor(elapsed / 1000)}s
          </span>
        )}
      </div>
      {running && (
        <>
          <div style={{ height: 6, background: 'var(--qa-surface-muted)', borderRadius: 3, margin: '8px 0', overflow: 'hidden' }}>
            {progress?.percent != null && (
              <div style={{ width: `${progress.percent}%`, height: '100%', background: 'var(--qa-accent-strong)', transition: 'width .3s' }} />
            )}
          </div>
          <div className="qa-row qa-row--between">
            <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
              {progress ? `${STAGE_LABEL[progress.stage] ?? progress.stage} · ${progress.percent != null ? `${progress.percent}%` : '进度未知'}` : '等待进度事件…'}
              {progress?.message ? ` · ${progress.message}` : ''}
            </span>
            {onCancel && (
              <button className="qa-btn qa-btn--sm" onClick={onCancel}>
                取消运行
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** 指标卡组：名称+值+单位统一表达；颜色不单独表达优劣（P1） */
const METRIC_DEFS: { key: keyof RunMetrics; label: string; fmt: (v: number) => string; hint: string }[] = [
  { key: 'total_return', label: '总收益', fmt: (v) => fmtPct(v), hint: '区间累计收益率' },
  { key: 'annual_return', label: '年化收益', fmt: (v) => fmtPct(v), hint: '按 252 交易日年化' },
  { key: 'max_drawdown', label: '最大回撤', fmt: (v) => fmtPct(v), hint: '负值，越接近 0 越好' },
  { key: 'sharpe', label: '夏普比率', fmt: (v) => fmtNum(v), hint: '无风险利率取 0' },
  { key: 'sortino', label: '索提诺', fmt: (v) => fmtNum(v), hint: '下行波动调整收益' },
  { key: 'calmar', label: '卡玛比率', fmt: (v) => fmtNum(v), hint: '年化收益 / 最大回撤' },
  { key: 'trade_count', label: '交易笔数', fmt: (v) => fmtNum(v, 0), hint: '成交次数' },
  { key: 'win_rate', label: '胜率', fmt: (v) => fmtPct(v), hint: '盈利交易占比' },
  { key: 'benchmark_return', label: '基准收益', fmt: (v) => fmtPct(v), hint: '同期基准指数收益' },
];

export function MetricCards({ metrics, extra }: { metrics: RunMetrics | null; extra?: { label: string; value: string }[] }) {
  const items = METRIC_DEFS.map((d) => ({
    label: d.label,
    value: metrics ? d.fmt((metrics[d.key] ?? NaN) as number) : '—',
    hint: d.hint,
  })).concat(extra?.map((e) => ({ label: e.label, value: e.value, hint: '' })) ?? []);
  return (
    <div className="qa-metric-grid" role="list" aria-label="核心指标">
      {items.map((m) => (
        <div key={m.label} className="qa-card qa-metric-card" role="listitem" title={m.hint}>
          <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{m.label}</span>
          <strong style={{ fontSize: 'var(--qa-fs-lead)' }}>{m.value}</strong>
        </div>
      ))}
    </div>
  );
}

/** 净值曲线：权益 vs 基准 + 买卖标记 */
export function EquityChart({ run }: { run: StrategyRunDetail }) {
  const option = useMemo<EChartsOption>(() => {
    const ts = run.equity.map((e) => e.ts.slice(0, 10));
    // 权益曲线上定位买卖标记（找不到对应交易日的标记跳过）
    const equityByDay = new Map(run.equity.map((e) => [e.ts.slice(0, 10), e.equity]));
    const buyMarks = run.trades
      .filter((t) => t.side === 'buy')
      .map((t) => ({ day: t.ts.slice(0, 10), equity: equityByDay.get(t.ts.slice(0, 10)) }))
      .filter((m): m is { day: string; equity: number } => m.equity !== undefined);
    const sellMarks = run.trades
      .filter((t) => t.side === 'sell')
      .map((t) => ({ day: t.ts.slice(0, 10), equity: equityByDay.get(t.ts.slice(0, 10)) }))
      .filter((m): m is { day: string; equity: number } => m.equity !== undefined);
    return {
      tooltip: { trigger: 'axis' },
      legend: { data: ['策略权益', '基准'] },
      grid: { left: 60, right: 20, top: 36, bottom: 28 },
      xAxis: { type: 'category', data: ts },
      yAxis: { type: 'value', scale: true },
      series: [
        {
          name: '策略权益',
          type: 'line',
          data: run.equity.map((e) => e.equity),
          showSymbol: false,
          lineStyle: { width: 1.6 },
          markPoint: {
            symbolSize: 34,
            data: [
              ...buyMarks.map((m) => ({ name: 'B', coord: [m.day, m.equity], value: 'B', itemStyle: { color: '#16a34a' } })),
              ...sellMarks.map((m) => ({ name: 'S', coord: [m.day, m.equity], value: 'S', itemStyle: { color: '#dc2626' } })),
            ].slice(0, 60),
          },
        },
        { name: '基准', type: 'line', data: run.equity.map((e) => e.benchmark), showSymbol: false, lineStyle: { width: 1, type: 'dashed' } },
      ],
    };
  }, [run]);
  return (
    <section aria-label="净值曲线">
      <EChart option={option} height={280} ariaLabel="策略净值与基准对照曲线，附买卖标记" />
      <details className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)', marginTop: 4 }}>
        <summary>查看曲线数据摘要</summary>
        <p>
          期初 {fmtMoney(run.equity[0]?.equity)} → 期末 {fmtMoney(run.equity[run.equity.length - 1]?.equity)}；
          基准期末 {fmtMoney(run.equity[run.equity.length - 1]?.benchmark)}；数据点 {run.equity.length} 个（文本替代）。
        </p>
      </details>
    </section>
  );
}

/** 交易时间线：搜索 + 分页（分页不改变运行身份） */
export function TradesTable({ trades }: { trades: Trade[] }) {
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const limit = 20;
  const filtered = useMemo(
    () => trades.filter((t) => !q || t.symbol.includes(q.toUpperCase()) || t.reason.includes(q)),
    [trades, q],
  );
  const pageItems = filtered.slice(offset, offset + limit);
  return (
    <div>
      <div className="qa-row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <input
          className="qa-input"
          style={{ maxWidth: 260 }}
          placeholder="按标的或备注搜索"
          value={q}
          aria-label="交易搜索"
          onChange={(e) => { setQ(e.target.value); setOffset(0); }}
        />
        <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>共 {filtered.length} 笔</span>
      </div>
      <div className="qa-table-wrap">
        <table className="qa-table" aria-label="交易时间线">
          <thead>
            <tr>
              <th>时间</th><th>标的</th><th>方向</th><th>开平</th><th>价格</th><th>数量</th><th>手续费</th><th>备注</th>
            </tr>
          </thead>
          <tbody>
            {pageItems.map((t, i) => (
              <tr key={i}>
                <td>{fmtDateTime(t.ts)}</td>
                <td className="qa-mono">{t.symbol}</td>
                <td className={t.side === 'buy' ? 'qa-num--up' : 'qa-num--down'}>{t.side === 'buy' ? '买入 B' : '卖出 S'}</td>
                <td>{t.offset === 'open' ? '开仓' : '平仓'}</td>
                <td>{fmtNum(t.price)}</td>
                <td>{t.qty}</td>
                <td>{fmtMoney(t.fee)}</td>
                <td className="qa-muted">{t.reason}</td>
              </tr>
            ))}
            {pageItems.length === 0 && (
              <tr><td colSpan={8} style={{ textAlign: 'center', padding: 20 }}>该运行没有交易记录</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <Pager offset={offset} limit={limit} total={filtered.length} onChange={setOffset} />
    </div>
  );
}

/** 日志查看器：搜索 + 分页 */
export function LogViewer({ logs }: { logs: { ts: string; level: string; message: string }[] }) {
  const [q, setQ] = useState('');
  const [level, setLevel] = useState('');
  const [offset, setOffset] = useState(0);
  const limit = 20;
  const filtered = useMemo(
    () => logs.filter((l) => (!q || l.message.includes(q)) && (!level || l.level === level)),
    [logs, q, level],
  );
  const pageItems = filtered.slice(offset, offset + limit);
  return (
    <div>
      <div className="qa-row" style={{ marginBottom: 8 }}>
        <input className="qa-input" style={{ maxWidth: 220 }} placeholder="搜索日志" value={q} aria-label="日志搜索" onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <select className="qa-select" style={{ width: 'auto' }} value={level} aria-label="日志级别" onChange={(e) => { setLevel(e.target.value); setOffset(0); }}>
          <option value="">全部级别</option>
          <option value="info">info</option>
          <option value="warning">warning</option>
          <option value="error">error</option>
        </select>
      </div>
      <div className="qa-table-wrap">
        <table className="qa-table" aria-label="策略日志">
          <thead><tr><th>时间</th><th>级别</th><th>内容</th></tr></thead>
          <tbody>
            {pageItems.map((l, i) => (
              <tr key={i}>
                <td>{fmtDateTime(l.ts)}</td>
                <td className={l.level === 'error' ? 'qa-num--down' : ''}>{l.level}</td>
                <td style={{ whiteSpace: 'normal' }}>{l.message}</td>
              </tr>
            ))}
            {pageItems.length === 0 && <tr><td colSpan={3} style={{ textAlign: 'center', padding: 20 }}>暂无日志</td></tr>}
          </tbody>
        </table>
      </div>
      <Pager offset={offset} limit={limit} total={filtered.length} onChange={setOffset} />
    </div>
  );
}

/** 版本历史弹窗：重命名 / 恢复 / 删除 */
export function VersionHistoryModal({
  title,
  versions,
  loading,
  error,
  onRefresh,
  onRename,
  onRestore,
  onDelete,
  onClose,
}: {
  title: string;
  versions: VersionSummary[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onRename: (vid: string, name: string) => Promise<void>;
  onRestore: (vid: string) => Promise<void>;
  onDelete: (vid: string) => Promise<void>;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  return (
    <Modal title={`版本历史 · ${title}`} onClose={onClose} wide>
      <StateView
        state={loading ? 'loading' : error ? 'error' : versions.length === 0 ? 'empty' : 'success'}
        error={error}
        onRetry={onRefresh}
        emptyText="尚无保存的版本；可在成功运行结果上保存版本。"
      >
        <div className="qa-table-wrap">
          <table className="qa-table" aria-label="版本列表">
            <thead><tr><th>版本号</th><th>名称</th><th>关联运行</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id}>
                  <td>v{v.version_number}</td>
                  <td>
                    {editing === v.id ? (
                      <form
                        className="qa-row"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          await onRename(v.id, draft);
                          setEditing(null);
                        }}
                      >
                        <input className="qa-input" value={draft} autoFocus aria-label="版本名称" onChange={(e) => setDraft(e.target.value)} />
                        <button className="qa-btn qa-btn--sm qa-btn--primary" type="submit">保存</button>
                      </form>
                    ) : (
                      v.name
                    )}
                  </td>
                  <td className="qa-mono">{v.run_id ? v.run_id.slice(0, 8) : '—'}</td>
                  <td>{fmtDateTime(v.created_at)}</td>
                  <td>
                    <div className="qa-row">
                      <button className="qa-btn qa-btn--sm" onClick={() => { setEditing(v.id); setDraft(v.name); }}>重命名</button>
                      <button className="qa-btn qa-btn--sm" onClick={() => void onRestore(v.id)}>恢复</button>
                      <button
                        className="qa-btn qa-btn--sm qa-btn--danger"
                        onClick={async () => {
                          const ok = await uiActions.confirm({
                            title: '删除版本',
                            body: `删除版本 v${v.version_number}「${v.name}」后不可恢复；已绑定该版本的仿真账户将受影响。`,
                            confirmText: '删除',
                            danger: true,
                          });
                          if (ok) await onDelete(v.id);
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </StateView>
    </Modal>
  );
}

/** 标的详情弹窗：日 K + 买卖标记 + 该标的交易时间线（UI 规格 §4.3） */
export function SymbolDetailModal({
  symbol,
  market,
  trades,
  periodRange,
  onClose,
}: {
  symbol: string;
  market: 'stock' | 'futures';
  trades: Trade[];
  periodRange: { start: string; end: string };
  onClose: () => void;
}) {
  const [bars, setBars] = useState<{ ts: string; o: number; h: number; l: number; c: number; v: number }[] | null>(null);
  const [state, setState] = useState<'loading' | 'error' | 'success'>('loading');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setState('loading');
    marketApi
      .klines({ market, symbol, period: '1d', limit: 300, end_date: periodRange.end })
      .then((r) => {
        if (!alive) return;
        setBars(r.bars);
        setState('success');
      })
      .catch((e) => {
        if (!alive) return;
        setError((e as Error).message);
        setState('error');
      });
    return () => { alive = false; };
  }, [symbol, market, periodRange.end]);

  const symbolTrades = trades.filter((t) => t.symbol === symbol);
  const option = useMemo<EChartsOption>(() => {
    if (!bars) return {};
    return {
      tooltip: { trigger: 'axis' },
      grid: [{ left: 60, right: 20, top: 16, bottom: '58%' }, { left: 60, right: 20, top: '52%', height: '20%' }],
      xAxis: [
        { type: 'category', data: bars.map((b) => b.ts.slice(0, 10)), gridIndex: 0 },
        { type: 'category', data: bars.map((b) => b.ts.slice(0, 10)), gridIndex: 1 },
      ],
      yAxis: [{ scale: true, gridIndex: 0 }, { gridIndex: 1 }],
      series: [
        {
          name: '日K',
          type: 'candlestick',
          data: bars.map((b) => [b.o, b.c, b.l, b.h]),
          itemStyle: { color: '#16a34a', color0: '#dc2626', borderColor: '#16a34a', borderColor0: '#dc2626' },
          markPoint: {
            symbolSize: 26,
            data: symbolTrades
              .map((t) => ({ name: t.side === 'buy' ? 'B' : 'S', coord: [t.ts.slice(0, 10), t.price], value: t.side === 'buy' ? 'B' : 'S', itemStyle: { color: t.side === 'buy' ? '#0e7490' : '#9a3412' } }))
              .slice(0, 80),
          },
        },
        { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: bars.map((b) => b.v) },
      ],
    };
  }, [bars, symbolTrades]);

  return (
    <Modal title={`标的详情 · ${symbol}`} onClose={onClose} wide>
      <StateView state={state} error={error} onRetry={onClose} loadingText="加载日 K 数据…">
        {bars && (
          <>
            <EChart option={option} height={340} ariaLabel={`${symbol} 日 K 线与买卖标记`} />
            <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
              展示 {bars.length} 根日 K（至 {periodRange.end}）；B=买入标记，S=卖出标记。
            </p>
          </>
        )}
      </StateView>
      <h3 style={{ fontSize: 'var(--qa-fs-lead)', margin: '14px 0 8px' }}>该标的交易时间线</h3>
      {symbolTrades.length === 0 ? (
        <p className="qa-muted">该运行期间此标的无交易。</p>
      ) : (
        <div className="qa-table-wrap">
          <table className="qa-table" aria-label={`${symbol} 交易时间线`}>
            <thead><tr><th>时间</th><th>方向</th><th>开平</th><th>价格</th><th>数量</th><th>备注</th></tr></thead>
            <tbody>
              {symbolTrades.map((t, i) => (
                <tr key={i}>
                  <td>{fmtDateTime(t.ts)}</td>
                  <td className={t.side === 'buy' ? 'qa-num--up' : 'qa-num--down'}>{t.side === 'buy' ? '买入 B' : '卖出 S'}</td>
                  <td>{t.offset === 'open' ? '开仓' : '平仓'}</td>
                  <td>{fmtNum(t.price)}</td>
                  <td>{t.qty}</td>
                  <td className="qa-muted">{t.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

/** 结果头部：固定显示运行时间/区间/快照来源（P0 要求） */
export function ResultMetaBar({ run }: { run: { created_at: string; params: { period_start: string; period_end: string }; data_version?: string; status: RunStatus } }) {
  const fromHistory = true;
  return (
    <InlineNotice kind={fromHistory ? 'info' : 'success'}>
      结果来自{fromHistory ? '历史快照' : '当前草稿'}：运行于 {fmtDateTime(run.created_at)}；
      回测区间 {fmtCompactDate(run.params.period_start)} ~ {fmtCompactDate(run.params.period_end)}；
      数据版本 {run.data_version ?? 'SYNTHETIC-v2'}（合成数据，研究演示用）。
      {run.status === 'succeeded' ? '' : '（该运行未成功结束，部分结果不可得）'}
    </InlineNotice>
  );
}
