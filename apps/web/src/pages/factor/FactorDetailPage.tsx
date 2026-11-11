// 因子详情：并排结构（左=编辑与参数，右=分析结果，UI 规格 §4.4）
// 公式/Python 切换保留文本；分析参数绑定运行；版本管理；AI 优化；因子转策略
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  factorApi, factorRunStreamUrl,
  type FactorDetail, type FactorRunSummary, type FactorData,
  type ToStrategyFuturesConfig, type ToStrategyStockConfig,
} from '../../lib/factorApi';
import type { ValidateResp, VersionSummary } from '../../lib/strategyApi';
import { CodeEditor } from '../../components/CodeEditor';
import { RunProgress, ValidationBadge, ValidationErrors, VersionHistoryModal } from '../../components/runs';
import { InlineNotice, Modal, StateView } from '../../components/common';
import { FactorMetricCards, GroupReturnChart, IcDistributionChart, IcSeriesChart, LagChart, LongShortChart, TopFactorTable } from './FactorCharts';
import { uiActions } from '../../stores/ui';
import { fmtCompactDate, fmtDateTime } from '../../lib/format';
import { MARKET_LABEL, RUN_STATUS_LABEL, type RunStatus } from '../../types/api';
import '../strategy/StrategyDetailPage.css';

const DEFAULT_ANALYSIS = {
  period_start: '20240101',
  period_end: '20260101',
  adjustment_cycle: 5,
  group_number: 5,
  factor_direction: 1 as 1 | -1,
  stock_pool: '沪深300',
  market_type: null as string | null,
};

export function FactorDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();

  const [factor, setFactor] = useState<FactorDetail | null>(null);
  const [draft, setDraft] = useState<FactorDetail | null>(null);
  const [assetState, setAssetState] = useState<'loading' | 'error' | 'success'>('loading');
  const [assetError, setAssetError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [validation, setValidation] = useState<ValidateResp | null>(null);
  const [validating, setValidating] = useState(false);
  const [leftTab, setLeftTab] = useState<'params' | 'versions'>('params');
  const [versionOpen, setVersionOpen] = useState(false);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  const [runs, setRuns] = useState<FactorRunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [factorData, setFactorData] = useState<FactorData | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [toStrategyOpen, setToStrategyOpen] = useState(false);
  const pollRef = useRef<number | null>(null);

  const loadAsset = useCallback(() => {
    setAssetState('loading');
    factorApi
      .get(id)
      .then((f) => {
        setFactor(f);
        setDraft(structuredClone(f));
        setAssetState('success');
      })
      .catch((e) => {
        setAssetError((e as Error).message);
        setAssetState('error');
      });
  }, [id]);

  const loadRuns = useCallback(() => {
    return factorApi.runs(id).then((p) => {
      setRuns(p.items);
      return p.items;
    }).catch(() => [] as FactorRunSummary[]);
  }, [id]);

  useEffect(() => {
    loadAsset();
    void loadRuns().then((items) => {
      if (items.length > 0) setSelectedRunId(items[0].id);
    });
  }, [loadAsset, loadRuns]);

  useEffect(() => {
    if (!selectedRunId) { setFactorData(null); return; }
    setRunLoading(true);
    setRunError(null);
    factorApi
      .runDetail(selectedRunId)
      .then((d) => setFactorData(d.factor_data ?? null))
      .catch((e) => setRunError((e as Error).message))
      .finally(() => setRunLoading(false));
  }, [selectedRunId]);

  // 非终态运行轮询
  useEffect(() => {
    const unfinished = runs.find((r) => !['succeeded', 'failed', 'cancelled'].includes(r.status));
    if (!unfinished) {
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = null;
      return;
    }
    if (pollRef.current) return;
    pollRef.current = window.setInterval(async () => {
      const items = await loadRuns();
      const still = items.find((r) => !['succeeded', 'failed', 'cancelled'].includes(r.status));
      if (!still && pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
        if (items.length > 0) setSelectedRunId(items[0].id);
      }
    }, 3000);
    return () => {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [runs, loadRuns]);

  const activeRun = runs.find((r) => !['succeeded', 'failed', 'cancelled'].includes(r.status)) ?? null;

  const dirty = useMemo(
    () => !!draft && !!factor && (
      draft.name !== factor.name || draft.description !== factor.description ||
      draft.code !== factor.code || draft.code_type !== factor.code_type ||
      JSON.stringify(draft.parameters) !== JSON.stringify(factor.parameters)
    ),
    [draft, factor],
  );

  const runValidation = useCallback(async (code: string, codeType: 'formula' | 'python') => {
    if (!draft) return;
    setValidating(true);
    try {
      const resp = await factorApi.validateCode({ code, code_type: codeType, market: draft.market, scope: 'full' });
      setValidation(resp);
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setValidating(false);
    }
  }, [draft]);

  useEffect(() => {
    if (!draft) return;
    const t = window.setTimeout(() => void runValidation(draft.code, draft.code_type), 700);
    return () => window.clearTimeout(t);
  }, [draft?.code, draft?.code_type, runValidation, draft]);

  const save = async () => {
    if (!draft || !factor || !dirty) return;
    setSaving(true);
    try {
      const next = await factorApi.patch(id, {
        name: draft.name, description: draft.description,
        code: draft.code, code_type: draft.code_type,
        parameters: draft.parameters, revision: factor.revision,
      });
      setFactor(next);
      setDraft(structuredClone(next));
      uiActions.success('已保存');
    } catch (e) {
      uiActions.error((e as Error).message);
      if ((e as { code?: number }).code === 40901) loadAsset();
    } finally {
      setSaving(false);
    }
  };

  const runAnalysis = async () => {
    if (!validation?.ok) {
      uiActions.error('请先通过校验再运行分析');
      return;
    }
    if (dirty) {
      const ok = await uiActions.confirm({
        title: '存在未保存的修改',
        body: '分析将使用最近保存的代码。先保存再运行？',
        confirmText: '保存并运行',
        cancelText: '按已保存版本运行',
      });
      if (ok) await save();
    }
    setRunning(true);
    try {
      await factorApi.runAnalysis(id, `${id}-${Date.now()}`);
      uiActions.success('分析任务已提交');
      const items = await loadRuns();
      setRuns(items);
      if (items[0]) setSelectedRunId(items[0].id);
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const loadVersions = useCallback(() => {
    setVersionsLoading(true);
    factorApi.versions(id)
      .then((p) => setVersions(p.items))
      .catch((e) => uiActions.error((e as Error).message))
      .finally(() => setVersionsLoading(false));
  }, [id]);

  if (assetState !== 'success' || !draft || !factor) {
    return <div className="qa-page"><StateView state={assetState} error={assetError} onRetry={loadAsset} loadingText="加载因子…" emptyText="因子不存在" /></div>;
  }

  const ap = { ...DEFAULT_ANALYSIS, ...(factor.parameters.analysis ?? {}) };
  const setParam = (patch: Partial<typeof DEFAULT_ANALYSIS>) =>
    setDraft((d) => (d ? { ...d, parameters: { analysis: { ...d.parameters.analysis, ...patch } } } : d));

  return (
    <div className="qa-page" style={{ maxWidth: 'none' }}>
      <div className="qa-row qa-row--between" style={{ marginBottom: 12 }}>
        <div>
          <div className="qa-row" style={{ gap: 8 }}>
            <Link to="/factors" className="qa-btn qa-btn--sm">← 因子库</Link>
            <span className="qa-badge">{MARKET_LABEL[factor.market]}</span>
            <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>修订 r{factor.revision}</span>
          </div>
          <input className="qa-inline-title" value={draft.name} aria-label="因子名称" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input className="qa-inline-desc" value={draft.description} placeholder="添加描述…" aria-label="因子描述" onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </div>
      </div>

      {dirty && <InlineNotice kind="warning">当前草稿已修改未保存；右侧结果来自历史分析快照。</InlineNotice>}

      <div className="qa-split">
        {/* 左：编辑与参数 */}
        <div className="qa-split-pane">
          <div className="qa-card qa-card-pad">
            <div role="tablist" aria-label="左侧面板" className="qa-row" style={{ marginBottom: 10 }}>
              <button role="tab" aria-selected={leftTab === 'params'} className={`qa-btn qa-btn--sm ${leftTab === 'params' ? 'qa-btn--primary' : ''}`} onClick={() => setLeftTab('params')}>分析参数</button>
              <button role="tab" aria-selected={leftTab === 'versions'} className={`qa-btn qa-btn--sm ${leftTab === 'versions' ? 'qa-btn--primary' : ''}`} onClick={() => { setLeftTab('versions'); setVersionOpen(true); loadVersions(); }}>历史版本</button>
            </div>

            {leftTab === 'params' && (
              <div className="qa-params-grid">
                <div className="qa-field">
                  <label htmlFor="fa-start">分析起始（YYYYMMDD）</label>
                  <input id="fa-start" className="qa-input qa-mono" value={ap.period_start} onChange={(e) => setParam({ period_start: e.target.value })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="fa-end">分析结束</label>
                  <input id="fa-end" className="qa-input qa-mono" value={ap.period_end} onChange={(e) => setParam({ period_end: e.target.value })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="fa-cycle">调仓周期（天）</label>
                  <input id="fa-cycle" className="qa-input" type="number" min={1} value={ap.adjustment_cycle} onChange={(e) => setParam({ adjustment_cycle: Number(e.target.value) })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="fa-groups">分组数</label>
                  <input id="fa-groups" className="qa-input" type="number" min={2} max={10} value={ap.group_number} onChange={(e) => setParam({ group_number: Number(e.target.value) })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="fa-dir">因子方向</label>
                  <select id="fa-dir" className="qa-select" value={ap.factor_direction} onChange={(e) => setParam({ factor_direction: Number(e.target.value) as 1 | -1 })}>
                    <option value={1}>正向（值大→多头）</option>
                    <option value={-1}>反向（值小→多头）</option>
                  </select>
                </div>
                <div className="qa-field">
                  <label htmlFor="fa-pool">股票池</label>
                  <select id="fa-pool" className="qa-select" value={ap.stock_pool} onChange={(e) => setParam({ stock_pool: e.target.value })}>
                    <option value="沪深300">沪深300</option>
                    <option value="中证500">中证500</option>
                    <option value="全市场">全市场</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          <div className="qa-card qa-card-pad" style={{ flex: 1 }}>
            <div className="qa-row qa-row--between" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
              <div className="qa-row">
                {/* 公式/Python 切换：保留文本，不自动转换语义 */}
                <div role="radiogroup" aria-label="因子类型" className="qa-row">
                  {(['formula', 'python'] as const).map((t) => (
                    <button key={t} role="radio" aria-checked={draft.code_type === t} className={`qa-btn qa-btn--sm ${draft.code_type === t ? 'qa-btn--primary' : ''}`}
                      onClick={() => { setDraft({ ...draft, code_type: t }); uiActions.toast('已切换类型：编辑器文本已保留，但不会自动转换语义，请修改代码并重新校验', 'info'); }}>
                      {t === 'formula' ? '公式' : 'Python'}
                    </button>
                  ))}
                </div>
                <ValidationBadge state={validating ? 'checking' : !validation ? 'idle' : validation.ok ? 'ok' : 'failed'} errorCount={validation?.errors.length} />
              </div>
              <div className="qa-row">
                <button className="qa-btn qa-btn--sm" onClick={() => void runValidation(draft.code, draft.code_type)}>重新校验</button>
              </div>
            </div>
            {draft.code_type === 'formula' ? (
              <input
                className="qa-input qa-mono"
                style={{ fontSize: 'var(--qa-fs-body)' }}
                value={draft.code}
                aria-label="因子公式"
                placeholder="如 (close - delay(close, 5)) / delay(close, 5)"
                onChange={(e) => setDraft({ ...draft, code: e.target.value })}
              />
            ) : (
              <CodeEditor value={draft.code} onChange={(code) => setDraft({ ...draft, code })} ariaLabel="因子代码编辑器" />
            )}
            {validation && !validation.ok && <ValidationErrors errors={validation.errors} />}
            <div className="qa-row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
              <button className="qa-btn" disabled={!dirty || saving} onClick={save}>{saving ? '保存中…' : '保存'}</button>
              <button className="qa-btn qa-btn--accent" disabled={running} onClick={runAnalysis}>{running ? '提交中…' : '▶ 运行分析'}</button>
            </div>
          </div>
        </div>

        {/* 右：分析结果 */}
        <div className="qa-split-pane">
          <div className="qa-card qa-card-pad">
            <div className="qa-row qa-row--between" style={{ flexWrap: 'wrap' }}>
              <div className="qa-row">
                <label htmlFor="frun-select" className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>历史分析</label>
                <select id="frun-select" className="qa-select" style={{ width: 'auto', minWidth: 220 }} value={selectedRunId ?? ''} onChange={(e) => setSelectedRunId(e.target.value || null)}>
                  <option value="">未选择</option>
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>{fmtDateTime(r.created_at)} · {RUN_STATUS_LABEL[r.status]}</option>
                  ))}
                </select>
              </div>
              <div className="qa-row">
                {activeRun && (
                  <button className="qa-btn qa-btn--sm" onClick={async () => {
                    try { await factorApi.cancelRun(activeRun.id); uiActions.success('取消请求已受理'); void loadRuns(); }
                    catch (e) { uiActions.error((e as Error).message); }
                  }}>取消运行</button>
                )}
                <button className="qa-btn qa-btn--sm" onClick={async () => {
                  if (dirty) { uiActions.error('请先保存修改再使用 AI 优化'); return; }
                  try {
                    const resp = await factorApi.aiOptimize(id);
                    navigate(`/?conv=${resp.conversation_id}`);
                  } catch (e) { uiActions.error((e as Error).message); }
                }}>AI 优化</button>
                <button className="qa-btn qa-btn--sm" onClick={() => setToStrategyOpen(true)}>⇢ 因子转策略</button>
                {selectedRunId && (
                  <button className="qa-btn qa-btn--sm" onClick={async () => {
                    try {
                      const v = await factorApi.saveVersion(id, { run_id: selectedRunId });
                      uiActions.success(`已保存版本 v${v.version_number}`);
                    } catch (e) { uiActions.error((e as Error).message); }
                  }}>保存版本</button>
                )}
              </div>
            </div>
          </div>

          {activeRun && (
            <RunProgress runId={activeRun.id} streamUrl={factorRunStreamUrl(activeRun.id)} status={activeRun.status as RunStatus} startedAt={activeRun.created_at}
              onCancel={async () => {
                try { await factorApi.cancelRun(activeRun.id); void loadRuns(); } catch (e) { uiActions.error((e as Error).message); }
              }} />
          )}

          {runLoading ? (
            <StateView state="loading" loadingText="加载分析结果…" />
          ) : runError ? (
            <StateView state="error" error={runError} onRetry={() => setSelectedRunId(selectedRunId)} />
          ) : factorData ? (
            <>
              <InlineNotice kind="info">
                结果来自历史快照：分析于 {fmtDateTime(runs.find((r) => r.id === selectedRunId)?.created_at ?? '')}；
                区间 {fmtCompactDate(ap.period_start)} ~ {fmtCompactDate(ap.period_end)}；样本不足的指标以 — 显示（不可得，非 0）。
              </InlineNotice>
              <FactorMetricCards data={factorData} />
              <details open className="qa-card qa-card-pad">
                <summary>分组累计收益（主图）</summary>
                <GroupReturnChart data={factorData} />
              </details>
              <details open className="qa-card qa-card-pad">
                <summary>最新因子值</summary>
                <TopFactorTable data={factorData} />
              </details>
              <details className="qa-card qa-card-pad">
                <summary>IC / RankIC 序列</summary>
                <IcSeriesChart data={factorData} />
              </details>
              <details className="qa-card qa-card-pad">
                <summary>多空组合与超额收益</summary>
                <LongShortChart data={factorData} />
              </details>
              <details className="qa-card qa-card-pad">
                <summary>IC 分布 / 衰减 / 自相关</summary>
                <IcDistributionChart data={factorData} />
                <LagChart points={factorData.ic_charts.decay.map((d) => ({ lag: d.lag, value: d.ic }))} label="IC 衰减" />
                <LagChart points={factorData.ic_charts.autocorr} label="因子自相关" />
              </details>
            </>
          ) : (
            <StateView state="empty" emptyText="该因子尚未运行分析；通过校验后点击“运行分析”。">
              <button className="qa-btn qa-btn--sm" onClick={runAnalysis}>▶ 运行第一次分析</button>
            </StateView>
          )}
        </div>
      </div>

      {versionOpen && (
        <VersionHistoryModal
          title={factor.name}
          versions={versions}
          loading={versionsLoading}
          error={null}
          onRefresh={loadVersions}
          onRename={async (vid, name) => {
            try { await factorApi.patchVersion(id, vid, name); loadVersions(); }
            catch (e) { uiActions.error((e as Error).message); }
          }}
          onRestore={async (vid) => {
            try { await factorApi.restoreVersion(id, vid); uiActions.success('版本已恢复'); loadAsset(); }
            catch (e) { uiActions.error((e as Error).message); }
          }}
          onDelete={async (vid) => {
            try { await factorApi.deleteVersion(id, vid); uiActions.success('版本已删除'); loadVersions(); }
            catch (e) { uiActions.error((e as Error).message); }
          }}
          onClose={() => setVersionOpen(false)}
        />
      )}

      {toStrategyOpen && factor && (
        <ToStrategyModal
          factorMarket={factor.market}
          defaultName={`${factor.name}策略`}
          onClose={() => setToStrategyOpen(false)}
          onSubmit={async (config) => {
            try {
              const resp = await factorApi.toStrategy(id, config);
              uiActions.success('已进入关联会话生成策略；生成后需单独运行回测');
              navigate(`/?conv=${resp.conversation_id}`);
            } catch (e) {
              uiActions.error((e as Error).message);
            }
          }}
        />
      )}
    </div>
  );
}

/** 因子转策略表单：选股/期货两套配置（产品文档 §5.3） */
function ToStrategyModal({
  factorMarket, defaultName, onClose, onSubmit,
}: {
  factorMarket: 'stock' | 'futures';
  defaultName: string;
  onClose: () => void;
  onSubmit: (config: ToStrategyStockConfig | ToStrategyFuturesConfig) => Promise<void>;
}) {
  const kind: 'stock' | 'futures' = factorMarket === 'futures' ? 'futures' : 'stock';
  const [name, setName] = useState(defaultName);
  const [periodStart, setPeriodStart] = useState('20240101');
  const [periodEnd, setPeriodEnd] = useState('20260101');
  const [initCash, setInitCash] = useState(1000000);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [rebalanceDays, setRebalanceDays] = useState(5);
  const [bufferRatio, setBufferRatio] = useState(0.2);
  const [minHoldDays, setMinHoldDays] = useState(0);
  const [takeProfit, setTakeProfit] = useState<string>('');
  const [stopLoss, setStopLoss] = useState<string>('');
  // 选股特有
  const [stockPool, setStockPool] = useState('沪深300');
  const [topN, setTopN] = useState(10);
  const [weighting, setWeighting] = useState('equal');
  const [positionPerStock, setPositionPerStock] = useState(0.1);
  const [excludeSt, setExcludeSt] = useState(true);
  // 期货特有
  const [holdSymbols, setHoldSymbols] = useState(3);
  const [lotsPerSymbol, setLotsPerSymbol] = useState(1);
  const [busy, setBusy] = useState(false);

  const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s));

  return (
    <Modal
      title={`因子转${kind === 'stock' ? '选股' : '期货'}策略`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="qa-btn" onClick={onClose}>取消</button>
          <button
            className="qa-btn qa-btn--primary"
            disabled={busy || !name.trim()}
            onClick={async () => {
              setBusy(true);
              await onSubmit(
                kind === 'stock'
                  ? {
                      kind: 'stock', name: name.trim(), stock_pool: stockPool,
                      period_start: periodStart, period_end: periodEnd, init_cash: initCash,
                      factor_direction: direction, rebalance_days: rebalanceDays, top_n: topN,
                      weighting, position_per_stock: positionPerStock, buffer_ratio: bufferRatio,
                      min_hold_days: minHoldDays, take_profit: numOrNull(takeProfit),
                      stop_loss: numOrNull(stopLoss), exclude_st: excludeSt,
                    }
                  : {
                      kind: 'futures', name: name.trim(),
                      period_start: periodStart, period_end: periodEnd, init_cash: initCash,
                      factor_direction: direction, rebalance_days: rebalanceDays,
                      hold_symbols: holdSymbols, lots_per_symbol: lotsPerSymbol,
                      buffer_ratio: bufferRatio, min_hold_days: minHoldDays,
                      take_profit: numOrNull(takeProfit), stop_loss: numOrNull(stopLoss),
                    },
              );
              setBusy(false);
            }}
          >
            {busy ? '提交中…' : '提交并进入会话'}
          </button>
        </>
      }
    >
      <InlineNotice kind="info">提交后进入关联会话生成并校验策略；因子转策略不自动回测，生成后需单独运行。</InlineNotice>
      <div className="qa-params-grid" style={{ marginTop: 12 }}>
        <div className="qa-field">
          <label htmlFor="ts-name">策略名称</label>
          <input id="ts-name" className="qa-input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="qa-field">
          <label htmlFor="ts-start">回测起始</label>
          <input id="ts-start" className="qa-input qa-mono" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
        </div>
        <div className="qa-field">
          <label htmlFor="ts-end">回测结束</label>
          <input id="ts-end" className="qa-input qa-mono" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
        </div>
        <div className="qa-field">
          <label htmlFor="ts-cash">初始资金</label>
          <input id="ts-cash" className="qa-input" type="number" value={initCash} onChange={(e) => setInitCash(Number(e.target.value))} />
        </div>
        <div className="qa-field">
          <label htmlFor="ts-dir">因子方向</label>
          <select id="ts-dir" className="qa-select" value={direction} onChange={(e) => setDirection(Number(e.target.value) as 1 | -1)}>
            <option value={1}>正向</option><option value={-1}>反向</option>
          </select>
        </div>
        <div className="qa-field">
          <label htmlFor="ts-reb">调仓周期（天）</label>
          <input id="ts-reb" className="qa-input" type="number" min={1} value={rebalanceDays} onChange={(e) => setRebalanceDays(Number(e.target.value))} />
        </div>
        {kind === 'stock' ? (
          <>
            <div className="qa-field">
              <label htmlFor="ts-pool">股票池</label>
              <select id="ts-pool" className="qa-select" value={stockPool} onChange={(e) => setStockPool(e.target.value)}>
                <option>沪深300</option><option>中证500</option><option>全市场</option>
              </select>
            </div>
            <div className="qa-field">
              <label htmlFor="ts-topn">Top-N 持股数</label>
              <input id="ts-topn" className="qa-input" type="number" min={1} value={topN} onChange={(e) => setTopN(Number(e.target.value))} />
            </div>
            <div className="qa-field">
              <label htmlFor="ts-weight">加权方式</label>
              <select id="ts-weight" className="qa-select" value={weighting} onChange={(e) => setWeighting(e.target.value)}>
                <option value="equal">等权</option><option value="cap">市值加权</option><option value="signal">信号加权</option>
              </select>
            </div>
            <div className="qa-field">
              <label htmlFor="ts-pos">单股仓位上限</label>
              <input id="ts-pos" className="qa-input" type="number" step="0.05" value={positionPerStock} onChange={(e) => setPositionPerStock(Number(e.target.value))} />
            </div>
          </>
        ) : (
          <>
            <div className="qa-field">
              <label htmlFor="ts-hold">持有品种数</label>
              <input id="ts-hold" className="qa-input" type="number" min={1} value={holdSymbols} onChange={(e) => setHoldSymbols(Number(e.target.value))} />
            </div>
            <div className="qa-field">
              <label htmlFor="ts-lots">每品种手数</label>
              <input id="ts-lots" className="qa-input" type="number" min={1} value={lotsPerSymbol} onChange={(e) => setLotsPerSymbol(Number(e.target.value))} />
            </div>
          </>
        )}
        <div className="qa-field">
          <label htmlFor="ts-buf">换仓缓冲</label>
          <input id="ts-buf" className="qa-input" type="number" step="0.05" value={bufferRatio} onChange={(e) => setBufferRatio(Number(e.target.value))} />
        </div>
        <div className="qa-field">
          <label htmlFor="ts-minh">最短持有天数</label>
          <input id="ts-minh" className="qa-input" type="number" min={0} value={minHoldDays} onChange={(e) => setMinHoldDays(Number(e.target.value))} />
        </div>
        <div className="qa-field">
          <label htmlFor="ts-tp">止盈（留空不启用）</label>
          <input id="ts-tp" className="qa-input" placeholder="如 0.2" value={takeProfit} onChange={(e) => setTakeProfit(e.target.value)} />
        </div>
        <div className="qa-field">
          <label htmlFor="ts-sl">止损（留空不启用）</label>
          <input id="ts-sl" className="qa-input" placeholder="如 0.1" value={stopLoss} onChange={(e) => setStopLoss(e.target.value)} />
        </div>
        {kind === 'stock' && (
          <div className="qa-field">
            <label>
              <input type="checkbox" checked={excludeSt} onChange={(e) => setExcludeSt(e.target.checked)} /> 过滤 ST 股票
            </label>
          </div>
        )}
      </div>
    </Modal>
  );
}
