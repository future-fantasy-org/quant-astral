// 运行历史：左右分区（左=资产列表，右=运行列表+排序+摘要）
// 取消运行的缺失指标显示“不可得”，不显示成零（UI 规格 §4.5）
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { historyApi } from '../lib/tuningApi';
import { fmtPct, fmtNum, fmtDateTime } from '../lib/format';
import { PageHeader, StateView } from '../components/common';
import { MARKET_LABEL, RUN_STATUS_LABEL, type RunStatus } from '../types/api';
import type { StrategyRunSummary } from '../lib/strategyApi';

type Asset = { id: string; name: string; market: string; run_count: number; last_run_at: string | null };

const SORTS = [
  { value: 'created_at', label: '按运行时间' },
  { value: 'total_return', label: '按总收益' },
  { value: 'sharpe', label: '按夏普' },
  { value: 'max_drawdown', label: '按最大回撤' },
  { value: 'trade_count', label: '按交易笔数' },
];

/** 缺失指标统一展示为“不可得” */
function metricOrNa(v: number | null | undefined, fmt: (x: number) => string): string {
  return v === null || v === undefined ? '不可得' : fmt(v);
}

export function HistoryPage() {
  const [kind, setKind] = useState<'strategy' | 'factor'>('strategy');
  const [market, setMarket] = useState<string>('');
  const [q, setQ] = useState('');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [assetsState, setAssetsState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [selectedAsset, setSelectedAsset] = useState<string | null>(null);
  const [runs, setRuns] = useState<StrategyRunSummary[]>([]);
  const [runsState, setRunsState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [sortBy, setSortBy] = useState('created_at');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  const loadAssets = useCallback(() => {
    setAssetsState('loading');
    const call =
      kind === 'strategy'
        ? historyApi.strategiesPage({ market: market || undefined, q: q || undefined })
        : historyApi.factorsPage({ market: market || undefined, q: q || undefined });
    call
      .then((p) => {
        const items = p.items.map((x) => ({
          id: 'strategy_id' in x ? x.strategy_id : x.factor_id,
          name: x.name,
          market: x.market,
          run_count: x.run_count,
          last_run_at: x.last_run_at,
        }));
        setAssets(items);
        setAssetsState(items.length === 0 ? 'empty' : 'success');
        setSelectedAsset((prev) => (prev && items.some((i) => i.id === prev) ? prev : items[0]?.id ?? null));
      })
      .catch(() => setAssetsState('error'));
  }, [kind, market, q]);

  useEffect(() => {
    const t = window.setTimeout(loadAssets, 250);
    return () => window.clearTimeout(t);
  }, [loadAssets]);

  useEffect(() => {
    if (!selectedAsset) { setRuns([]); setRunsState('loading'); return; }
    setRunsState('loading');
    const call =
      kind === 'strategy'
        ? historyApi.strategyRunsPage({ strategy_id: selectedAsset, sort_by: sortBy, sort_order: sortOrder })
        : historyApi.factorRunsPage({ factor_id: selectedAsset, sort_by: sortBy, sort_order: sortOrder });
    call
      .then((p) => {
        setRuns(p.items as StrategyRunSummary[]);
        setRunsState(p.items.length === 0 ? 'empty' : 'success');
      })
      .catch(() => setRunsState('error'));
  }, [selectedAsset, kind, sortBy, sortOrder]);

  return (
    <div className="qa-page">
      <PageHeader title="运行历史" desc="按策略或因子检索历史运行；点击行进入对应结果上下文。" />
      <div className="qa-row" style={{ marginBottom: 14 }}>
        <div role="tablist" aria-label="资产类型" className="qa-row">
          {(['strategy', 'factor'] as const).map((k) => (
            <button key={k} role="tab" aria-selected={kind === k} className={`qa-btn qa-btn--sm ${kind === k ? 'qa-btn--primary' : ''}`} onClick={() => { setKind(k); setSelectedAsset(null); }}>
              {k === 'strategy' ? '策略' : '因子'}
            </button>
          ))}
        </div>
        <select className="qa-select" style={{ width: 'auto' }} value={market} aria-label="市场筛选" onChange={(e) => setMarket(e.target.value)}>
          <option value="">全部市场</option>
          <option value="stock">股票</option>
          <option value="futures">期货</option>
        </select>
        <input className="qa-input" style={{ maxWidth: 220 }} placeholder="搜索名称" value={q} aria-label="资产搜索" onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="qa-split">
        {/* 左：资产列表 */}
        <div className="qa-split-pane" style={{ flex: '0 0 300px' }}>
          <div className="qa-card" style={{ padding: 6, overflowY: 'auto', maxHeight: '70vh' }} role="list" aria-label="资产列表">
            <StateView state={assetsState} error="资产加载失败" onRetry={loadAssets} emptyText="尚无运行记录">
              {assets.map((a) => (
                <button
                  key={a.id}
                  role="listitem"
                  className={`qa-history-asset ${selectedAsset === a.id ? 'qa-history-asset--active' : ''}`}
                  onClick={() => setSelectedAsset(a.id)}
                >
                  <span className="qa-row qa-row--between">
                    <strong>{a.name}</strong>
                    <span className="qa-badge">{MARKET_LABEL[a.market as 'stock' | 'futures']}</span>
                  </span>
                  <span className="qa-muted" style={{ fontSize: 11 }}>
                    {a.run_count} 次运行 · 最近 {fmtDateTime(a.last_run_at)}
                  </span>
                </button>
              ))}
            </StateView>
          </div>
        </div>

        {/* 右：运行列表 */}
        <div className="qa-split-pane">
          <div className="qa-row" style={{ marginBottom: 8 }}>
            <select className="qa-select" style={{ width: 'auto' }} value={sortBy} aria-label="排序指标" onChange={(e) => setSortBy(e.target.value)}>
              {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <button className="qa-btn qa-btn--sm" onClick={() => setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}>
              {sortOrder === 'desc' ? '↓ 降序' : '↑ 升序'}
            </button>
          </div>
          <StateView state={runsState} error="运行列表加载失败" onRetry={() => setSelectedAsset(selectedAsset)} emptyText={selectedAsset ? '所选资产尚未运行；可进入编辑页发起首次回测。' : '请先选择资产'}>
            <div className="qa-table-wrap">
              <table className="qa-table" aria-label="运行记录">
                <thead>
                  <tr>
                    <th>状态</th><th>时间</th><th>区间</th><th>总收益</th><th>夏普</th><th>最大回撤</th><th>交易数</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => {
                    const cancelled = r.status === 'cancelled' || r.status === 'failed';
                    return (
                      <tr key={r.id}>
                        <td><span className={`qa-status qa-status--${r.status}`}>{RUN_STATUS_LABEL[r.status as RunStatus]}</span></td>
                        <td>{fmtDateTime(r.created_at)}</td>
                        <td className="qa-mono">{r.params?.period_start}~{r.params?.period_end}</td>
                        <td className={r.metrics?.total_return != null && r.metrics.total_return > 0 ? 'qa-num--up' : r.metrics?.total_return != null && r.metrics.total_return < 0 ? 'qa-num--down' : ''}>
                          {cancelled ? <span className="qa-muted">不可得</span> : metricOrNa(r.metrics?.total_return, (x) => fmtPct(x))}
                        </td>
                        <td>{cancelled ? <span className="qa-muted">不可得</span> : metricOrNa(r.metrics?.sharpe, (x) => fmtNum(x))}</td>
                        <td>{cancelled ? <span className="qa-muted">不可得</span> : metricOrNa(r.metrics?.max_drawdown, (x) => fmtPct(x))}</td>
                        <td>{cancelled ? <span className="qa-muted">不可得</span> : metricOrNa(r.metrics?.trade_count, (x) => fmtNum(x, 0))}</td>
                        <td>
                          {kind === 'strategy' ? (
                            <Link className="qa-btn qa-btn--sm" to={`/strategies/${r.strategy_id}`}>查看结果</Link>
                          ) : (
                            <span className="qa-muted">因子运行</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </StateView>
        </div>
      </div>
    </div>
  );
}
