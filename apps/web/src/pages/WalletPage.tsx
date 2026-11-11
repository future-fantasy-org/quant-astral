// 算力钱包：剩余算力与余额构成；运行后刷新（侧栏轮询同样反映扣减）
import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/fetchClient';
import { PageHeader, StateView, InlineNotice } from '../components/common';
import { fmtMoney, fmtDateTime } from '../lib/format';

interface Wallet {
  computingPower: number;
  freeBalance: number;
  rechargeBalance: number;
  giftBalance: number;
  subscriptionBalance: number;
  debt: number;
  updated_at: string;
}

/** 各类运行的单次算力消耗（契约 §8） */
const COST_TABLE: { label: string; cost: number }[] = [
  { label: '策略回测', cost: 50 },
  { label: '因子分析', cost: 30 },
  { label: '调优（每候选）', cost: 20 },
  { label: 'LLM 调用（每次）', cost: 5 },
];

export function WalletPage() {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    apiFetch<Wallet>('/pandaApi/userWallet/myWallet')
      .then(setWallet)
      .catch((e) => setError((e as Error).message));
  };
  useEffect(load, []);

  return (
    <div className="qa-page" style={{ maxWidth: 720 }}>
      <PageHeader
        title="算力"
        desc="生成、分析与运行按平台规则消耗算力；额度不足（错误码 41001）时对应操作会被拒绝。"
        actions={<button className="qa-btn" onClick={load}>⟳ 刷新</button>}
      />
      <StateView state={error ? 'error' : wallet ? 'success' : 'loading'} error={error} onRetry={load} loadingText="加载钱包…">
        {wallet && (
          <>
            {wallet.debt > 0 && <InlineNotice kind="warning">当前存在算力欠费 {fmtMoney(wallet.debt)}，部分操作可能受限。</InlineNotice>}
            <div className="qa-metric-grid" style={{ marginBottom: 16 }}>
              <div className="qa-card qa-metric-card">
                <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>剩余算力</span>
                <strong style={{ fontSize: 'var(--qa-fs-display)', color: 'var(--qa-accent-strong)' }}>{wallet.computingPower}</strong>
              </div>
              {[
                ['赠送余额', wallet.giftBalance],
                ['充值余额', wallet.rechargeBalance],
                ['订阅余额', wallet.subscriptionBalance],
                ['免费额度', wallet.freeBalance],
              ].map(([label, v]) => (
                <div key={String(label)} className="qa-card qa-metric-card">
                  <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{label}</span>
                  <strong style={{ fontSize: 'var(--qa-fs-lead)' }}>{fmtMoney(Number(v))}</strong>
                </div>
              ))}
            </div>
            <div className="qa-card qa-card-pad">
              <strong>计费参考</strong>
              <table className="qa-table" style={{ marginTop: 8 }} aria-label="算力消耗表">
                <thead><tr><th>操作</th><th>单次消耗</th></tr></thead>
                <tbody>
                  {COST_TABLE.map((c) => (
                    <tr key={c.label}><td>{c.label}</td><td>{c.cost}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)', marginTop: 8 }}>
                更新时间：{fmtDateTime(wallet.updated_at)}；运行结束后侧栏与页面会刷新反映扣减。
              </p>
            </div>
          </>
        )}
      </StateView>
    </div>
  );
}
