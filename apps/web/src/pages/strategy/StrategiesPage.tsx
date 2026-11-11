// 策略库：市场筛选、搜索、排序、新建弹窗、卡片网格、删除（确认名称）
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { strategyApi, type StrategyCard } from '../../lib/strategyApi';
import { fmtPct, fmtNum, fmtDateTime, trendClass } from '../../lib/format';
import { Modal, PageHeader, StateView } from '../../components/common';
import { uiActions } from '../../stores/ui';
import { REFERENCE_MARKET_LABEL, type ReferenceMarket } from '../../types/api';
import './StrategiesPage.css';

type Filter = 'all' | ReferenceMarket;

/** 净值缩略图（内联 SVG，不依赖图表库） */
function EquitySpark({ points }: { points: { ts: string; equity: number }[] }) {
  if (points.length < 2) return null;
  const vals = points.map((p) => p.equity);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const w = 150;
  const h = 36;
  const path = points
    .map((p, i) => `${(i / (points.length - 1)) * w},${h - ((p.equity - min) / (max - min || 1)) * (h - 4) - 2}`)
    .join(' ');
  const up = vals[vals.length - 1] >= vals[0];
  return (
    <svg width={w} height={h} role="img" aria-label="净值缩略图">
      <polyline points={path} fill="none" stroke={up ? 'var(--qa-up)' : 'var(--qa-down)'} strokeWidth="1.5" />
    </svg>
  );
}

export function StrategiesPage() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [sortBy, setSortBy] = useState('updated_at');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [items, setItems] = useState<StrategyCard[]>([]);
  const [state, setState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState<ReferenceMarket | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setState('loading');
    strategyApi
      .page({
        market: filter === 'futures' ? 'futures' : filter === 'all' ? undefined : 'stock',
        reference_market: filter === 'all' || filter === 'futures' ? undefined : filter,
        q: q || undefined,
        sort_by: sortBy,
        sort_order: sortOrder,
        limit: 60,
      })
      .then((p) => {
        setItems(p.items);
        setState(p.items.length === 0 ? 'empty' : 'success');
      })
      .catch((e) => {
        setError((e as Error).message);
        setState('error');
      });
  }, [filter, q, sortBy, sortOrder]);

  useEffect(() => {
    const t = window.setTimeout(load, 250); // 搜索防抖
    return () => window.clearTimeout(t);
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      const { id } = await strategyApi.create({
        name: name.trim(),
        description: desc.trim(),
        market: createOpen === 'futures' ? 'futures' : 'stock',
        reference_market: createOpen!,
      });
      uiActions.success('策略已创建，进入详情编辑代码与参数');
      navigate(`/strategies/${id}`);
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (s: StrategyCard) => {
    const ok = await uiActions.confirm({
      title: `删除策略「${s.name}」`,
      body: '将删除该策略的代码、参数与版本；历史运行记录不可再关联到该策略。此操作不可恢复。',
      confirmText: '删除',
      danger: true,
      confirmName: { label: '策略名称', expect: s.name },
    });
    if (!ok) return;
    try {
      await strategyApi.delete(s.id, s.name);
      uiActions.success('策略已删除');
      load();
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  return (
    <div className="qa-page">
      <PageHeader
        title="策略库"
        desc="管理股票、期货与 ETF 策略资产；卡片显示最近回测摘要与净值缩略图。"
        actions={
          <>
            <button className="qa-btn" onClick={() => { setCreateOpen('stock'); setName(''); setDesc(''); }}>＋ 股票策略</button>
            <button className="qa-btn" onClick={() => { setCreateOpen('futures'); setName(''); setDesc(''); }}>＋ 期货策略</button>
            <button className="qa-btn" onClick={() => { setCreateOpen('etf'); setName(''); setDesc(''); }}>＋ ETF 策略</button>
          </>
        }
      />

      <div className="qa-row" style={{ marginBottom: 16, flexWrap: 'wrap' }}>
        <div role="tablist" aria-label="市场筛选" className="qa-row">
          {(['all', 'stock', 'futures', 'etf'] as Filter[]).map((f) => (
            <button
              key={f}
              role="tab"
              aria-selected={filter === f}
              className={`qa-btn qa-btn--sm ${filter === f ? 'qa-btn--primary' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? '全部' : REFERENCE_MARKET_LABEL[f]}
            </button>
          ))}
        </div>
        <input
          className="qa-input"
          style={{ maxWidth: 240 }}
          placeholder="搜索名称、代码或备注"
          value={q}
          aria-label="策略搜索"
          onChange={(e) => setQ(e.target.value)}
        />
        <select className="qa-select" style={{ width: 'auto' }} value={sortBy} aria-label="排序指标" onChange={(e) => setSortBy(e.target.value)}>
          <option value="updated_at">按更新时间</option>
          <option value="total_return">按总收益</option>
          <option value="sharpe">按夏普</option>
          <option value="max_drawdown">按最大回撤</option>
        </select>
        <button
          className="qa-btn qa-btn--sm"
          aria-label={`切换为${sortOrder === 'desc' ? '升序' : '降序'}`}
          onClick={() => setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
        >
          {sortOrder === 'desc' ? '↓ 降序' : '↑ 升序'}
        </button>
      </div>

      <StateView state={state} error={error} onRetry={load} emptyText={q || filter !== 'all' ? '没有符合条件的策略，试试清除筛选条件' : '暂无策略，点击右上角新建'}>
        <div className="qa-asset-grid">
          {items.map((s) => (
            <article key={s.id} className="qa-card qa-asset-card">
              <Link to={`/strategies/${s.id}`} className="qa-asset-main" aria-label={`打开策略 ${s.name}`}>
                <div className="qa-row qa-row--between">
                  <strong>{s.name}</strong>
                  <span className="qa-badge">{REFERENCE_MARKET_LABEL[s.reference_market]}</span>
                </div>
                <p className="qa-muted" style={{ margin: '4px 0 8px', fontSize: 'var(--qa-fs-caption)', minHeight: 32 }}>
                  {s.description || '暂无描述'}
                </p>
                {s.equity_thumbnail && s.equity_thumbnail.length > 1 && <EquitySpark points={s.equity_thumbnail} />}
                <div className="qa-row" style={{ gap: 12, marginTop: 6, fontSize: 'var(--qa-fs-caption)' }}>
                  {s.last_run_summary ? (
                    <>
                      <span>总收益 <span className={trendClass(s.last_run_summary.total_return)}>{fmtPct(s.last_run_summary.total_return, 1)}</span></span>
                      <span>夏普 {fmtNum(s.last_run_summary.sharpe, 1)}</span>
                    </>
                  ) : (
                    <span className="qa-muted">暂无回测</span>
                  )}
                </div>
                <span className="qa-muted" style={{ fontSize: 11 }}>更新于 {fmtDateTime(s.updated_at)}</span>
              </Link>
              <div className="qa-row qa-row--between" style={{ borderTop: '1px solid var(--qa-border)', paddingTop: 6 }}>
                <button className="qa-btn qa-btn--ghost qa-btn--sm" onClick={() => void remove(s)} aria-label={`删除策略 ${s.name}`}>
                  🗑 删除
                </button>
                <span className="qa-muted" style={{ fontSize: 11 }}>{s.id.slice(0, 8)}</span>
              </div>
            </article>
          ))}
        </div>
      </StateView>

      {createOpen && (
        <Modal
          title={`新建${REFERENCE_MARKET_LABEL[createOpen]}策略`}
          onClose={() => setCreateOpen(null)}
          footer={
            <>
              <button className="qa-btn" onClick={() => setCreateOpen(null)}>取消</button>
              <button className="qa-btn qa-btn--primary" disabled={!name.trim() || busy} onClick={create}>
                {busy ? '创建中…' : '创建并进入编辑'}
              </button>
            </>
          }
        >
          <div className="qa-field">
            <label htmlFor="st-name">策略名称</label>
            <input id="st-name" className="qa-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div className="qa-field">
            <label htmlFor="st-desc">描述（可选）</label>
            <textarea id="st-desc" className="qa-textarea" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
            创建后进入详情页编辑代码与回测参数；{createOpen === 'etf' ? 'ETF 策略按股票市场运行，基准参考 ETF。' : ''}
          </p>
        </Modal>
      )}
    </div>
  );
}
