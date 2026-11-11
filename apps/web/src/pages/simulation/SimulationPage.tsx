// 仿真盘列表 + 创建弹窗（选有版本的策略 → 版本下拉 → 初始资金）
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { simApi, type SimAccountListItem, type VersionedStrategy } from '../../lib/simApi';
import { Modal, PageHeader, StateView } from '../../components/common';
import { fmtMoney, fmtDateTime } from '../../lib/format';
import { uiActions } from '../../stores/ui';
import { MARKET_LABEL } from '../../types/api';

const STATUS_LABEL: Record<string, string> = {
  running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', failed: '失败', unknown: '状态未知',
};

export function SimulationPage() {
  const [items, setItems] = useState<SimAccountListItem[]>([]);
  const [state, setState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [versioned, setVersioned] = useState<VersionedStrategy[]>([]);
  const [strategyId, setStrategyId] = useState('');
  const [versionId, setVersionId] = useState('');
  const [name, setName] = useState('');
  const [initCash, setInitCash] = useState(1000000);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setState('loading');
    simApi
      .list()
      .then((p) => {
        setItems(p.items);
        setState(p.items.length === 0 ? 'empty' : 'success');
      })
      .catch((e) => {
        setError((e as Error).message);
        setState('error');
      });
  }, []);

  useEffect(() => { load(); }, [load]);

  const openCreate = async () => {
    setCreateOpen(true);
    try {
      const p = await simApi.versionedPage({});
      setVersioned(p.items);
    } catch (e) {
      uiActions.error((e as Error).message);
      setCreateOpen(false);
    }
  };

  const selected = versioned.find((v) => v.id === strategyId);

  const create = async () => {
    setBusy(true);
    try {
      await simApi.create({
        strategy_id: strategyId,
        version_id: versionId,
        name: name.trim() || undefined,
        init_cash: initCash,
      });
      uiActions.success('仿真账户已创建（初始状态：已停止）');
      setCreateOpen(false);
      load();
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="qa-page">
      <PageHeader
        title="仿真盘"
        desc="绑定已保存策略版本、使用虚拟资金模拟交易；不接入真实资金。每用户最多 5 个账户。"
        actions={<button className="qa-btn qa-btn--primary" onClick={openCreate}>＋ 创建仿真账户</button>}
      />

      <StateView state={state} error={error} onRetry={load} emptyText="尚无仿真账户；需先在策略详情保存版本，再创建账户。">
        <div className="qa-table-wrap">
          <table className="qa-table" aria-label="仿真账户列表">
            <thead>
              <tr><th>账户</th><th>市场</th><th>绑定策略</th><th>版本</th><th>状态</th><th>更新时间</th><th></th></tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id}>
                  <td><strong>{a.name}</strong></td>
                  <td><span className="qa-badge">{MARKET_LABEL[a.market]}</span></td>
                  <td>{a.strategy_name}</td>
                  <td>v{a.version_number}</td>
                  <td><span className={`qa-status qa-status--${a.status === 'running' ? 'running' : a.status === 'failed' ? 'failed' : 'stopped'}`}>{STATUS_LABEL[a.status] ?? a.status}</span></td>
                  <td>{fmtDateTime(a.updated_at)}</td>
                  <td><Link className="qa-btn qa-btn--sm" to={`/simulation/${a.id}`}>详情</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </StateView>

      {createOpen && (
        <Modal
          title="创建仿真账户"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button className="qa-btn" onClick={() => setCreateOpen(false)}>取消</button>
              <button className="qa-btn qa-btn--primary" disabled={!strategyId || !versionId || initCash <= 0 || busy} onClick={create}>
                {busy ? '创建中…' : '创建账户'}
              </button>
            </>
          }
        >
          {versioned.length === 0 ? (
            <p className="qa-muted">没有可用的已保存版本策略；请先在策略详情页保存版本（ETF 策略不支持仿真）。</p>
          ) : (
            <>
              <div className="qa-field">
                <label htmlFor="sim-strategy">选择策略（需已保存版本；仅股票/期货）</label>
                <select
                  id="sim-strategy"
                  className="qa-select"
                  value={strategyId}
                  onChange={(e) => {
                    setStrategyId(e.target.value);
                    setVersionId('');
                  }}
                >
                  <option value="">请选择</option>
                  {versioned.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}（{MARKET_LABEL[v.market]}）</option>
                  ))}
                </select>
              </div>
              <div className="qa-field">
                <label htmlFor="sim-version">运行版本</label>
                <select id="sim-version" className="qa-select" value={versionId} onChange={(e) => setVersionId(e.target.value)} disabled={!selected}>
                  <option value="">请选择</option>
                  {selected?.versions.map((v) => (
                    <option key={v.id} value={v.id}>v{v.version_number} · {v.name}</option>
                  ))}
                </select>
              </div>
              <div className="qa-field">
                <label htmlFor="sim-name">账户名称（可选）</label>
                <input id="sim-name" className="qa-input" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="qa-field">
                <label htmlFor="sim-cash">初始资金（虚拟）</label>
                <input id="sim-cash" className="qa-input" type="number" min={1} value={initCash} onChange={(e) => setInitCash(Number(e.target.value))} />
                <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>预览：{fmtMoney(initCash, 0)} 虚拟资金</span>
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
