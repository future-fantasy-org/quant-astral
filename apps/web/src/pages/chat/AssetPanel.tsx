// 对话产物面板（产品 §3.4 / UI 规格 §4.1）：会话内并排展示关联策略/因子，
// 可调宽度（拖动分隔，持久化）、窄屏改抽屉；提供名称/说明/参数/代码编辑、
// 校验状态、运行按钮、历史版本与历史结果入口、导出。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useStore } from '../../stores/createStore';
import { chatActions, chatStore, type ActiveAsset } from '../../stores/chat';
import { prefsActions, prefsStore } from '../../stores/prefs';
import { strategyApi, type StrategyDetail, type ValidateResp, type StrategyRunSummary } from '../../lib/strategyApi';
import { factorApi, type FactorDetail } from '../../lib/factorApi';
import { apiDownload } from '../../lib/fetchClient';
import { CodeEditor } from '../../components/CodeEditor';
import { ValidationBadge, ValidationErrors } from '../../components/runs';
import { InlineNotice, StateView } from '../../components/common';
import { uiActions } from '../../stores/ui';
import './AssetPanel.css';

/** 窄屏判断：<1100px 时产物面板改为抽屉 */
function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 1100px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1100px)');
    const fn = (e: MediaQueryListEvent) => setNarrow(e.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);
  return narrow;
}

/** 面板外壳：左侧拖动分隔（宽屏）/ 抽屉（窄屏） */
export function AssetPanelHost({ convId }: { convId: string }) {
  const { assetByConv } = useStore(chatStore);
  const { assetPanelWidth } = useStore(prefsStore);
  const asset = assetByConv[convId];
  const narrow = useIsNarrow();
  const draggingRef = useRef(false);

  // 拖动分隔调整宽度
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      prefsActions.setAssetPanelWidth(window.innerWidth - e.clientX);
    };
    const onUp = () => {
      draggingRef.current = false;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  if (!asset) return null;

  return (
    <aside
      className={`qa-asset-panel ${narrow ? 'qa-asset-panel--drawer' : ''}`}
      style={narrow ? undefined : { width: assetPanelWidth, flex: `0 0 ${assetPanelWidth}px` }}
      aria-label="产物面板"
    >
      {!narrow && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="产物面板宽度分隔线，可拖动调整"
          tabIndex={0}
          className="qa-asset-panel-divider"
          onMouseDown={() => {
            draggingRef.current = true;
            document.body.style.cursor = 'col-resize';
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') prefsActions.setAssetPanelWidth(assetPanelWidth + 24);
            if (e.key === 'ArrowRight') prefsActions.setAssetPanelWidth(assetPanelWidth - 24);
          }}
        />
      )}
      {asset.kind === 'strategy' ? (
        <StrategyPanelBody key={asset.id} id={asset.id} onClose={() => chatActions.setActiveAsset(convId, null)} />
      ) : (
        <FactorPanelBody key={asset.id} id={asset.id} onClose={() => chatActions.setActiveAsset(convId, null)} />
      )}
    </aside>
  );
}

/** ============ 策略产物 ============ */
function StrategyPanelBody({ id, onClose }: { id: string; onClose: () => void }) {
  const [strategy, setStrategy] = useState<StrategyDetail | null>(null);
  const [draft, setDraft] = useState<StrategyDetail | null>(null);
  const [state, setState] = useState<'loading' | 'error' | 'success'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidateResp | null>(null);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [runs, setRuns] = useState<StrategyRunSummary[]>([]);

  const load = useCallback(() => {
    strategyApi
      .get(id)
      .then((s) => {
        setStrategy(s);
        setDraft(structuredClone(s));
        setState('success');
      })
      .catch((e) => {
        setError((e as Error).message);
        setState('error');
      });
    strategyApi.runs(id).then((p) => setRuns(p.items)).catch(() => {});
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // 防抖自动校验
  useEffect(() => {
    if (!draft) return;
    const t = window.setTimeout(async () => {
      setValidating(true);
      try {
        setValidation(await strategyApi.validateCode({ code: draft.code, market: draft.market, reference_market: draft.reference_market, scope: 'full' }));
      } catch { /* 保留上次结果 */ } finally {
        setValidating(false);
      }
    }, 700);
    return () => window.clearTimeout(t);
  }, [draft]);

  const dirty = useMemo(() => !!draft && !!strategy && (
    draft.name !== strategy.name || draft.description !== strategy.description ||
    draft.code !== strategy.code || JSON.stringify(draft.parameters) !== JSON.stringify(strategy.parameters)
  ), [draft, strategy]);

  const save = async () => {
    if (!draft || !strategy) return;
    setSaving(true);
    try {
      const next = await strategyApi.patch(id, {
        name: draft.name, description: draft.description, code: draft.code,
        parameters: draft.parameters, revision: strategy.revision,
      });
      setStrategy(next);
      setDraft(structuredClone(next));
      uiActions.success('产物已保存（修订号已更新）');
    } catch (e) {
      uiActions.error((e as Error).message);
      if ((e as { code?: number }).code === 40901) load();
    } finally {
      setSaving(false);
    }
  };

  const runBacktest = async () => {
    if (!validation?.ok) {
      uiActions.error('代码校验未通过，请先修正');
      return;
    }
    if (dirty) {
      const ok = await uiActions.confirm({
        title: '存在未保存的修改',
        body: '回测将使用最近保存的代码与参数。先保存再运行？',
        confirmText: '保存并运行',
        cancelText: '按已保存版本运行',
      });
      if (ok) await save();
    }
    setRunning(true);
    try {
      await strategyApi.runBacktest(id, `${id}-panel-${Date.now()}`);
      uiActions.success('回测任务已提交，可在策略详情查看进度');
      strategyApi.runs(id).then((p) => setRuns(p.items)).catch(() => {});
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const latestSucceeded = runs.find((r) => r.status === 'succeeded');

  return (
    <PanelShell
      kindLabel="策略产物"
      title={draft?.name ?? '加载中…'}
      detailHref={`/strategies/${id}`}
      onClose={onClose}
      actions={
        <>
          <button className="qa-btn qa-btn--sm" disabled={!dirty || saving} onClick={save}>{saving ? '保存中…' : '保存'}</button>
          <button className="qa-btn qa-btn--sm qa-btn--accent" disabled={running} onClick={runBacktest}>{running ? '提交中…' : '▶ 运行回测'}</button>
        </>
      }
    >
      <StateView state={state} error={error} onRetry={load} loadingText="加载策略产物…">
        {draft && (
          <>
            {dirty && <InlineNotice kind="warning">当前编辑内容尚未保存；历史运行结果不受草稿影响。</InlineNotice>}
            <div className="qa-field">
              <label htmlFor="ap-name">名称</label>
              <input id="ap-name" className="qa-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </div>
            <div className="qa-field">
              <label htmlFor="ap-desc">说明</label>
              <textarea id="ap-desc" className="qa-textarea" rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>
            <div className="qa-row qa-row--between" style={{ margin: '6px 0' }}>
              <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>回测参数（快照见运行详情）</span>
              <Link to={`/strategies/${id}`} className="qa-btn qa-btn--ghost qa-btn--sm">编辑全部参数 →</Link>
            </div>
            <div className="qa-row" style={{ gap: 8, margin: '6px 0' }}>
              <ValidationBadge state={validating ? 'checking' : !validation ? 'idle' : validation.ok ? 'ok' : 'failed'} errorCount={validation?.errors.length} />
              <button className="qa-btn qa-btn--ghost qa-btn--sm" onClick={async () => {
                try {
                  if (dirty) { uiActions.error('使用 AI 修复前请先保存修改'); return; }
                  const resp = await strategyApi.aiRepair(id);
                  window.location.href = `/?conv=${resp.conversation_id}`;
                } catch (e) { uiActions.error((e as Error).message); }
              }}>AI 修复</button>
            </div>
            <CodeEditor value={draft.code} onChange={(code) => setDraft({ ...draft, code })} errorLine={validation && !validation.ok ? validation.errors.find((e) => e.line)?.line : undefined} ariaLabel="产物代码编辑器" />
            {validation && !validation.ok && <ValidationErrors errors={validation.errors} />}

            {/* 历史版本与历史结果入口 + 导出 */}
            <div className="qa-asset-panel-links">
              <strong style={{ fontSize: 'var(--qa-fs-caption)' }}>历史与导出</strong>
              <div className="qa-row" style={{ flexWrap: 'wrap' }}>
                <Link className="qa-btn qa-btn--sm" to={`/strategies/${id}`}>历史结果（{runs.length} 次运行）</Link>
                <Link className="qa-btn qa-btn--sm" to={`/strategies/${id}`}>历史版本</Link>
                <button
                  className="qa-btn qa-btn--sm"
                  disabled={!latestSucceeded}
                  onClick={() => latestSucceeded && void apiDownload(`/pandaApi/agent_quant/api/strategy-runs/${latestSucceeded.id}/trades.csv`, `trades-${latestSucceeded.id}.csv`)}
                  title={latestSucceeded ? '导出最近一次成功运行的全部交易' : '暂无成功运行'}
                >
                  导出 CSV
                </button>
                <button
                  className="qa-btn qa-btn--sm"
                  disabled={!latestSucceeded}
                  onClick={() => latestSucceeded && void apiDownload(`/pandaApi/agent_quant/api/strategy-runs/${latestSucceeded.id}/report.pdf`, `report-${latestSucceeded.id}.pdf`)}
                  title={latestSucceeded ? '导出最近一次成功运行的 PDF 报告' : '暂无成功运行'}
                >
                  导出 PDF
                </button>
              </div>
            </div>
          </>
        )}
      </StateView>
    </PanelShell>
  );
}

/** ============ 因子产物 ============ */
function FactorPanelBody({ id, onClose }: { id: string; onClose: () => void }) {
  const [factor, setFactor] = useState<FactorDetail | null>(null);
  const [draft, setDraft] = useState<FactorDetail | null>(null);
  const [state, setState] = useState<'loading' | 'error' | 'success'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidateResp | null>(null);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);

  const load = useCallback(() => {
    factorApi
      .get(id)
      .then((f) => {
        setFactor(f);
        setDraft(structuredClone(f));
        setState('success');
      })
      .catch((e) => {
        setError((e as Error).message);
        setState('error');
      });
  }, [id]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!draft) return;
    const t = window.setTimeout(async () => {
      setValidating(true);
      try {
        setValidation(await factorApi.validateCode({ code: draft.code, code_type: draft.code_type, market: draft.market, scope: 'full' }));
      } catch { /* 保留上次结果 */ } finally {
        setValidating(false);
      }
    }, 700);
    return () => window.clearTimeout(t);
  }, [draft]);

  const dirty = useMemo(() => !!draft && !!factor && (
    draft.name !== factor.name || draft.description !== factor.description ||
    draft.code !== factor.code || draft.code_type !== factor.code_type ||
    JSON.stringify(draft.parameters) !== JSON.stringify(factor.parameters)
  ), [draft, factor]);

  const save = async () => {
    if (!draft || !factor) return;
    setSaving(true);
    try {
      const next = await factorApi.patch(id, {
        name: draft.name, description: draft.description, code: draft.code,
        code_type: draft.code_type, parameters: draft.parameters, revision: factor.revision,
      });
      setFactor(next);
      setDraft(structuredClone(next));
      uiActions.success('因子已保存');
    } catch (e) {
      uiActions.error((e as Error).message);
      if ((e as { code?: number }).code === 40901) load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <PanelShell
      kindLabel="因子产物"
      title={draft?.name ?? '加载中…'}
      detailHref={`/factors/${id}`}
      onClose={onClose}
      actions={
        <>
          <button className="qa-btn qa-btn--sm" disabled={!dirty || saving} onClick={save}>{saving ? '保存中…' : '保存'}</button>
          <button
            className="qa-btn qa-btn--sm qa-btn--accent"
            disabled={running}
            onClick={async () => {
              if (!validation?.ok) { uiActions.error('请先通过校验'); return; }
              if (dirty) { uiActions.error('请先保存修改再运行分析'); return; }
              setRunning(true);
              try {
                await factorApi.runAnalysis(id, `${id}-panel-${Date.now()}`);
                uiActions.success('分析任务已提交，可在因子详情查看结果');
              } catch (e) {
                uiActions.error((e as Error).message);
              } finally {
                setRunning(false);
              }
            }}
          >
            {running ? '提交中…' : '▶ 运行分析'}
          </button>
        </>
      }
    >
      <StateView state={state} error={error} onRetry={load} loadingText="加载因子产物…">
        {draft && (
          <>
            {dirty && <InlineNotice kind="warning">当前编辑内容尚未保存。</InlineNotice>}
            <div className="qa-field">
              <label htmlFor="fp-name">名称</label>
              <input id="fp-name" className="qa-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </div>
            <div className="qa-field">
              <label htmlFor="fp-desc">说明</label>
              <textarea id="fp-desc" className="qa-textarea" rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>
            <div className="qa-row" style={{ margin: '6px 0' }}>
              <span className="qa-badge">{draft.code_type === 'formula' ? '公式' : 'Python'}</span>
              <ValidationBadge state={validating ? 'checking' : !validation ? 'idle' : validation.ok ? 'ok' : 'failed'} errorCount={validation?.errors.length} />
            </div>
            {draft.code_type === 'formula' ? (
              <input className="qa-input qa-mono" value={draft.code} aria-label="因子公式" onChange={(e) => setDraft({ ...draft, code: e.target.value })} />
            ) : (
              <CodeEditor value={draft.code} onChange={(code) => setDraft({ ...draft, code })} ariaLabel="因子代码编辑器" />
            )}
            {validation && !validation.ok && <ValidationErrors errors={validation.errors} />}
            <div className="qa-asset-panel-links">
              <div className="qa-row">
                <Link className="qa-btn qa-btn--sm" to={`/factors/${id}`}>历史分析与版本 →</Link>
              </div>
            </div>
          </>
        )}
      </StateView>
    </PanelShell>
  );
}

/** 面板通用外壳 */
function PanelShell({
  kindLabel, title, detailHref, onClose, actions, children,
}: {
  kindLabel: string;
  title: string;
  detailHref: string;
  onClose: () => void;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="qa-asset-panel-body">
      <header className="qa-asset-panel-header">
        <div>
          <span className="qa-badge qa-badge--accent">{kindLabel}</span>
          <h2 style={{ fontSize: 'var(--qa-fs-lead)', margin: '6px 0 0' }}>{title}</h2>
        </div>
        <div className="qa-row">
          <Link to={detailHref} className="qa-btn qa-btn--ghost qa-btn--sm" aria-label="打开完整详情页">打开详情 ↗</Link>
          <button className="qa-btn qa-btn--ghost qa-btn--sm" onClick={onClose} aria-label="关闭产物面板">✕</button>
        </div>
      </header>
      {actions && <div className="qa-row qa-asset-panel-actions">{actions}</div>}
      <div className="qa-asset-panel-scroll">{children}</div>
    </div>
  );
}

/** 从 asset_card 部件数据提取产物引用 */
export function assetFromCardData(data: unknown): ActiveAsset | null {
  const d = (data ?? {}) as { strategy_id?: string; factor_id?: string };
  if (d.strategy_id) return { kind: 'strategy', id: d.strategy_id };
  if (d.factor_id) return { kind: 'factor', id: d.factor_id };
  return null;
}
