// 因子库：全部/股票/期货筛选、搜索、新建、卡片网格、删除
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { factorApi, type FactorCard } from '../../lib/factorApi';
import { fmtNum, fmtDateTime } from '../../lib/format';
import { Modal, PageHeader, StateView } from '../../components/common';
import { uiActions } from '../../stores/ui';
import { MARKET_LABEL, type Market } from '../../types/api';

export function FactorsPage() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<'all' | Market>('all');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<FactorCard[]>([]);
  const [state, setState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState<Market | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setState('loading');
    factorApi
      .page({ market: filter === 'all' ? undefined : filter, q: q || undefined, limit: 60 })
      .then((p) => {
        setItems(p.items);
        setState(p.items.length === 0 ? 'empty' : 'success');
      })
      .catch((e) => {
        setError((e as Error).message);
        setState('error');
      });
  }, [filter, q]);

  useEffect(() => {
    const t = window.setTimeout(load, 250);
    return () => window.clearTimeout(t);
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      const { id } = await factorApi.create({ name: name.trim(), description: desc.trim(), market: createOpen! });
      uiActions.success('因子已创建，进入详情编辑公式或代码');
      navigate(`/factors/${id}`);
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (f: FactorCard) => {
    const ok = await uiActions.confirm({
      title: `删除因子「${f.name}」`,
      body: '将删除该因子的公式/代码、参数与版本，历史分析记录不可再关联。此操作不可恢复。',
      confirmText: '删除',
      danger: true,
      confirmName: { label: '因子名称', expect: f.name },
    });
    if (!ok) return;
    try {
      await factorApi.delete(f.id, f.name);
      uiActions.success('因子已删除');
      load();
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  return (
    <div className="qa-page">
      <PageHeader
        title="因子库"
        desc="管理股票与期货因子；卡片展示最近分析的 IC 与 ICIR 摘要。"
        actions={
          <>
            <button className="qa-btn" onClick={() => { setCreateOpen('stock'); setName(''); setDesc(''); }}>＋ 股票因子</button>
            <button className="qa-btn" onClick={() => { setCreateOpen('futures'); setName(''); setDesc(''); }}>＋ 期货因子</button>
          </>
        }
      />

      <div className="qa-row" style={{ marginBottom: 16 }}>
        <div role="tablist" aria-label="市场筛选" className="qa-row">
          {(['all', 'stock', 'futures'] as const).map((f) => (
            <button key={f} role="tab" aria-selected={filter === f} className={`qa-btn qa-btn--sm ${filter === f ? 'qa-btn--primary' : ''}`} onClick={() => setFilter(f)}>
              {f === 'all' ? '全部' : MARKET_LABEL[f]}
            </button>
          ))}
        </div>
        <input className="qa-input" style={{ maxWidth: 260 }} placeholder="搜索名称、公式或备注" value={q} aria-label="因子搜索" onChange={(e) => setQ(e.target.value)} />
      </div>

      <StateView state={state} error={error} onRetry={load} emptyText={q || filter !== 'all' ? '没有符合条件的因子' : '暂无因子，点击右上角新建'}>
        <div className="qa-asset-grid">
          {items.map((f) => (
            <article key={f.id} className="qa-card qa-asset-card">
              <Link to={`/factors/${f.id}`} className="qa-asset-main" aria-label={`打开因子 ${f.name}`}>
                <div className="qa-row qa-row--between">
                  <strong>{f.name}</strong>
                  <span className="qa-badge">{MARKET_LABEL[f.market]}</span>
                </div>
                <p className="qa-muted" style={{ margin: '4px 0 8px', fontSize: 'var(--qa-fs-caption)', minHeight: 32 }}>{f.description || '暂无描述'}</p>
                <div className="qa-row" style={{ gap: 12, fontSize: 'var(--qa-fs-caption)' }}>
                  <span className="qa-badge">{f.code_type === 'formula' ? '公式' : 'Python'}</span>
                  {f.last_analysis_summary ? (
                    <>
                      <span>IC 均值 {fmtNum(f.last_analysis_summary.ic_mean, 3)}</span>
                      <span>ICIR {fmtNum(f.last_analysis_summary.icir, 2)}</span>
                    </>
                  ) : (
                    <span className="qa-muted">暂无分析</span>
                  )}
                </div>
                <span className="qa-muted" style={{ fontSize: 11 }}>更新于 {fmtDateTime(f.updated_at)}</span>
              </Link>
              <div className="qa-row" style={{ borderTop: '1px solid var(--qa-border)', paddingTop: 6 }}>
                <button className="qa-btn qa-btn--ghost qa-btn--sm" onClick={() => void remove(f)} aria-label={`删除因子 ${f.name}`}>🗑 删除</button>
              </div>
            </article>
          ))}
        </div>
      </StateView>

      {createOpen && (
        <Modal
          title={`新建${MARKET_LABEL[createOpen]}因子`}
          onClose={() => setCreateOpen(null)}
          footer={
            <>
              <button className="qa-btn" onClick={() => setCreateOpen(null)}>取消</button>
              <button className="qa-btn qa-btn--primary" disabled={!name.trim() || busy} onClick={create}>{busy ? '创建中…' : '创建并进入编辑'}</button>
            </>
          }
        >
          <div className="qa-field">
            <label htmlFor="fc-name">因子名称</label>
            <input id="fc-name" className="qa-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div className="qa-field">
            <label htmlFor="fc-desc">描述（可选）</label>
            <textarea id="fc-desc" className="qa-textarea" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
        </Modal>
      )}
    </div>
  );
}
