// 空白工作台：模板分组卡片（契约 §2.4）
import { useEffect, useState } from 'react';
import { chatApi, type ChatTemplate } from '../../lib/chatApi';
import { StateView } from '../../components/common';

/** 模板分组展示顺序 */
const GROUP_ORDER = ['股票策略', '期货策略', 'ETF 策略', 'A股因子', '期货因子', '数据查询', 'QuantSkill', '常用工具'];

/** 后端 group 值 → 中文分组名兜底 */
function groupLabel(g: string): string {
  const map: Record<string, string> = {
    strategy: '策略模板',
    factor: '因子模板',
    query: '数据查询',
    skill: 'QuantSkill',
    tool: '常用工具',
    strategy_stock: '股票策略',
    strategy_futures: '期货策略',
    strategy_etf: 'ETF 策略',
    factor_stock: 'A股因子',
    factor_futures: '期货因子',
  };
  return map[g] ?? g;
}

export function TemplatesEmptyState({ onPick }: { onPick: (t: ChatTemplate) => void }) {
  const [templates, setTemplates] = useState<ChatTemplate[]>([]);
  const [state, setState] = useState<'loading' | 'error' | 'success'>('loading');
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setState('loading');
    chatApi
      .templates()
      .then((items) => {
        setTemplates(items);
        setState('success');
      })
      .catch((e) => {
        setError((e as Error).message);
        setState('error');
      });
  };
  useEffect(load, []);

  const groups = new Map<string, ChatTemplate[]>();
  for (const t of templates) {
    const g = groupLabel(t.group);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(t);
  }
  const ordered = [...groups.entries()].sort(
    (a, b) =>
      (GROUP_ORDER.indexOf(a[0]) === -1 ? 99 : GROUP_ORDER.indexOf(a[0])) -
      (GROUP_ORDER.indexOf(b[0]) === -1 ? 99 : GROUP_ORDER.indexOf(b[0])),
  );

  return (
    <div className="qa-chat-empty">
      <h1>想从哪儿开始？</h1>
      <p className="qa-muted">选择一个模板快速开始，或直接在下方输入框描述你的想法。</p>
      <StateView state={state === 'success' && ordered.length === 0 ? 'empty' : state} error={error} onRetry={load} emptyText="暂无可用模板">
        <div className="qa-tpl-groups">
          {ordered.map(([group, items]) => (
            <section key={group} aria-label={group}>
              <h2>{group}</h2>
              <div className="qa-tpl-grid">
                {items.map((t) => (
                  <button key={t.id} className="qa-tpl-card" onClick={() => onPick(t)}>
                    <span className="qa-row qa-row--between" style={{ width: '100%' }}>
                      <strong>{t.name}</strong>
                      {t.market && <span className="qa-badge">{t.market}</span>}
                    </span>
                    <span className="qa-muted">{t.description}</span>
                    {t.auto_backtest && (
                      <span className="qa-badge qa-badge--accent">⚡ 生成后自动回测</span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </StateView>
    </div>
  );
}
