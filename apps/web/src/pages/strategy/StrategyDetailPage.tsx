// 策略详情：左右并排（左=编辑与参数，右=运行与结果，UI 规格 §4.3）
// - 左：名称/描述内联编辑、参数表单、代码编辑器（校验徽标+AI修复）、保存（修订冲突提示）
// - 右：运行选择器、进度、指标卡、净值曲线、标的收益表、交易/日志、导出、版本管理、AI 优化
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { strategyApi, backtestProgressUrl, type StrategyDetail, type StrategyRunDetail, type StrategyRunSummary, type BacktestParams, type VersionSummary, type ValidateResp } from '../../lib/strategyApi';
import { apiDownload } from '../../lib/fetchClient';
import { CodeEditor } from '../../components/CodeEditor';
import { EquityChart, LogViewer, MetricCards, ResultMetaBar, RunProgress, SymbolDetailModal, TradesTable, ValidationBadge, ValidationErrors, VersionHistoryModal } from '../../components/runs';
import { InlineNotice, StateView } from '../../components/common';
import { uiActions } from '../../stores/ui';
import { fmtCompactDate, fmtDateTime, fmtMoney, fmtNum, trendClass } from '../../lib/format';
import { RUN_STATUS_LABEL, REFERENCE_MARKET_LABEL, type RunStatus } from '../../types/api';
import './StrategyDetailPage.css';

const DEFAULT_PARAMS: BacktestParams = {
  period_start: '20230101',
  period_end: '20260101',
  init_cash: 1000000,
  benchmark: 'SH000001',
  frequency: '1d',
  slippage: 0.001,
  fee_rate_multiplier: 1,
  margin_multiplier: 1,
};

export function StrategyDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();

  // ---- 资产与草稿 ----
  const [strategy, setStrategy] = useState<StrategyDetail | null>(null);
  const [assetState, setAssetState] = useState<'loading' | 'error' | 'success'>('loading');
  const [assetError, setAssetError] = useState<string | null>(null);
  const [draft, setDraft] = useState<StrategyDetail | null>(null);
  const [saving, setSaving] = useState(false);
  const [leftTab, setLeftTab] = useState<'params' | 'versions'>('params');
  const [versionOpen, setVersionOpen] = useState(false);

  // ---- 校验 ----
  const [validation, setValidation] = useState<ValidateResp | null>(null);
  const [validating, setValidating] = useState(false);

  // ---- 运行 ----
  const [runs, setRuns] = useState<StrategyRunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<StrategyRunDetail | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [activeRun, setActiveRun] = useState<StrategyRunSummary | null>(null);
  const [symbolModal, setSymbolModal] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const pollRef = useRef<number | null>(null);

  const loadAsset = useCallback(() => {
    setAssetState('loading');
    strategyApi
      .get(id)
      .then((s) => {
        setStrategy(s);
        setDraft(structuredClone(s));
        setAssetState('success');
      })
      .catch((e) => {
        setAssetError((e as Error).message);
        setAssetState('error');
      });
  }, [id]);

  const loadRuns = useCallback(() => {
    return strategyApi
      .runs(id)
      .then((p) => {
        setRuns(p.items);
        return p.items;
      })
      .catch(() => [] as StrategyRunSummary[]);
  }, [id]);

  useEffect(() => {
    loadAsset();
    void loadRuns().then((items) => {
      if (items.length > 0) setSelectedRunId(items[0].id);
    });
  }, [loadAsset, loadRuns]);

  // 选中运行 → 加载详情
  useEffect(() => {
    if (!selectedRunId) { setRunDetail(null); return; }
    setRunLoading(true);
    strategyApi
      .runDetail(selectedRunId)
      .then(setRunDetail)
      .catch((e) => uiActions.error((e as Error).message))
      .finally(() => setRunLoading(false));
  }, [selectedRunId]);

  // 非终态运行：轮询摘要直到终态
  useEffect(() => {
    const unfinished = runs.find((r) => !['succeeded', 'failed', 'cancelled'].includes(r.status));
    setActiveRun(unfinished ?? null);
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
        // 运行结束后默认选中新完成的结果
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

  const dirty = useMemo(() => !!draft && !!strategy && (
    draft.name !== strategy.name ||
    draft.description !== strategy.description ||
    draft.code !== strategy.code ||
    JSON.stringify(draft.parameters) !== JSON.stringify(strategy.parameters)
  ), [draft, strategy]);

  // ---- 校验（防抖自动 + 手动） ----
  const runValidation = useCallback(async (code: string, immediate = false) => {
    if (!draft) return;
    setValidating(true);
    try {
      const resp = await strategyApi.validateCode({
        code,
        market: draft.market,
        reference_market: draft.reference_market,
        scope: 'full',
      });
      setValidation(resp);
    } catch (e) {
      // 校验服务不可用时保留上次结果
      if (immediate) uiActions.error((e as Error).message);
    } finally {
      setValidating(false);
    }
  }, [draft]);

  useEffect(() => {
    if (!draft) return;
    const t = window.setTimeout(() => void runValidation(draft.code), 700);
    return () => window.clearTimeout(t);
  }, [draft?.code, runValidation, draft]);

  // ---- 保存（修订冲突 → 40901 提示） ----
  const save = async () => {
    if (!draft || !strategy || !dirty) return;
    setSaving(true);
    try {
      const next = await strategyApi.patch(id, {
        name: draft.name,
        description: draft.description,
        code: draft.code,
        parameters: draft.parameters,
        revision: strategy.revision,
      });
      setStrategy(next);
      setDraft(structuredClone(next));
      uiActions.success('已保存，修订号已更新');
    } catch (e) {
      uiActions.error((e as Error).message);
      if ((e as { code?: number }).code === 40901) loadAsset();
    } finally {
      setSaving(false);
    }
  };

  // ---- 运行回测（需校验通过 + 无未保存修改提示） ----
  const startBacktest = async () => {
    if (!validation?.ok) {
      uiActions.error('代码校验未通过，请先修正错误再运行回测');
      return;
    }
    if (dirty) {
      const ok = await uiActions.confirm({
        title: '存在未保存的修改',
        body: '运行回测将使用最近一次保存的代码与参数。建议先保存当前草稿。是否先保存再运行？',
        confirmText: '保存并运行',
        cancelText: '仍按已保存版本运行',
      });
      if (ok) await save();
    }
    setRunning(true);
    try {
      const key = `${id}-${Date.now()}`;
      const resp = await strategyApi.runBacktest(id, key);
      uiActions.success('回测任务已提交（幂等键已携带）');
      const items = await loadRuns();
      const newRun = items.find((r) => r.id === resp.run_id) ?? items[0];
      if (newRun) setSelectedRunId(newRun.id);
      // 若为非终态，进入轮询（上方 effect 处理）
      setRuns(items);
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const cancelRun = async () => {
    if (!activeRun) return;
    try {
      await strategyApi.cancelRun(activeRun.id);
      uiActions.success('取消请求已受理');
      void loadRuns();
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  // ---- 版本 ----
  const loadVersions = useCallback(() => {
    setVersionsLoading(true);
    strategyApi
      .versions(id)
      .then((p) => setVersions(p.items))
      .catch((e) => uiActions.error((e as Error).message))
      .finally(() => setVersionsLoading(false));
  }, [id]);

  const saveVersion = async () => {
    if (!runDetail || runDetail.status !== 'succeeded') {
      uiActions.error('仅成功的回测结果可保存版本');
      return;
    }
    try {
      const v = await strategyApi.saveVersion(id, { run_id: runDetail.id });
      uiActions.success(`已保存版本 v${v.version_number}（可绑定仿真账户）`);
      loadVersions();
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  // ---- AI ----
  const goChat = async (kind: 'repair' | 'optimize') => {
    if (dirty) {
      uiActions.error('请先保存修改，再使用 AI 功能');
      return;
    }
    try {
      const resp = kind === 'repair' ? await strategyApi.aiRepair(id) : await strategyApi.aiOptimize(id);
      navigate(`/?conv=${resp.conversation_id}`);
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  if (assetState !== 'success' || !draft || !strategy) {
    return (
      <div className="qa-page">
        <StateView
          state={assetState}
          error={assetError}
          onRetry={loadAsset}
          loadingText="加载策略…"
          emptyText="策略不存在"
        />
      </div>
    );
  }

  const bp = { ...DEFAULT_PARAMS, ...(strategy.parameters.backtest ?? {}) };
  const setParam = (patch: Partial<BacktestParams>) =>
    setDraft((d) => (d ? { ...d, parameters: { ...d.parameters, backtest: { ...d.parameters.backtest, ...patch } } } : d));

  const firstErrorLine = validation && !validation.ok ? validation.errors.find((e) => e.line)?.line : undefined;

  return (
    <div className="qa-page" style={{ maxWidth: 'none' }}>
      <div className="qa-row qa-row--between" style={{ marginBottom: 12 }}>
        <div>
          <div className="qa-row" style={{ gap: 8 }}>
            <Link to="/strategies" className="qa-btn qa-btn--sm">← 策略库</Link>
            <span className="qa-badge">{REFERENCE_MARKET_LABEL[strategy.reference_market]}</span>
            <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>修订 r{strategy.revision}</span>
          </div>
          {/* 名称/描述内联编辑 */}
          <input
            className="qa-inline-title"
            value={draft.name}
            aria-label="策略名称"
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          <input
            className="qa-inline-desc"
            value={draft.description}
            placeholder="添加描述…"
            aria-label="策略描述"
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
        </div>
      </div>

      {dirty && <InlineNotice kind="warning">当前草稿已修改且尚未保存；右侧结果仍来自历史快照，不代表草稿的运行结果。</InlineNotice>}

      <div className="qa-split">
        {/* ============ 左：编辑与参数 ============ */}
        <div className="qa-split-pane">
          <div className="qa-card qa-card-pad">
            <div role="tablist" aria-label="左侧面板" className="qa-row" style={{ marginBottom: 10 }}>
              <button role="tab" aria-selected={leftTab === 'params'} className={`qa-btn qa-btn--sm ${leftTab === 'params' ? 'qa-btn--primary' : ''}`} onClick={() => setLeftTab('params')}>参数设置</button>
              <button role="tab" aria-selected={leftTab === 'versions'} className={`qa-btn qa-btn--sm ${leftTab === 'versions' ? 'qa-btn--primary' : ''}`} onClick={() => { setLeftTab('versions'); setVersionOpen(true); loadVersions(); }}>历史版本</button>
            </div>

            {leftTab === 'params' && (
              <div className="qa-params-grid">
                <div className="qa-field">
                  <label htmlFor="bp-start">回测起始（YYYYMMDD）</label>
                  <input id="bp-start" className="qa-input qa-mono" value={bp.period_start} onChange={(e) => setParam({ period_start: e.target.value })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="bp-end">回测结束</label>
                  <input id="bp-end" className="qa-input qa-mono" value={bp.period_end} onChange={(e) => setParam({ period_end: e.target.value })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="bp-cash">初始资金</label>
                  <input id="bp-cash" className="qa-input" type="number" value={bp.init_cash} onChange={(e) => setParam({ init_cash: Number(e.target.value) })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="bp-bench">基准</label>
                  <input id="bp-bench" className="qa-input qa-mono" value={bp.benchmark} onChange={(e) => setParam({ benchmark: e.target.value })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="bp-freq">频率</label>
                  <select id="bp-freq" className="qa-select" value={bp.frequency} onChange={(e) => setParam({ frequency: e.target.value })}>
                    <option value="1d">日线</option>
                    <option value="1m">分钟</option>
                  </select>
                </div>
                <div className="qa-field">
                  <label htmlFor="bp-slip">滑点（比例）</label>
                  <input id="bp-slip" className="qa-input" type="number" step="0.0005" value={bp.slippage} onChange={(e) => setParam({ slippage: Number(e.target.value) })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="bp-fee">手续费倍率</label>
                  <input id="bp-fee" className="qa-input" type="number" step="0.1" value={bp.fee_rate_multiplier} onChange={(e) => setParam({ fee_rate_multiplier: Number(e.target.value) })} />
                </div>
                <div className="qa-field">
                  <label htmlFor="bp-margin">保证金倍率（期货）</label>
                  <input id="bp-margin" className="qa-input" type="number" step="0.1" value={bp.margin_multiplier} onChange={(e) => setParam({ margin_multiplier: Number(e.target.value) })} />
                </div>
              </div>
            )}
          </div>

          <div className="qa-card qa-card-pad" style={{ flex: 1 }}>
            <div className="qa-row qa-row--between" style={{ marginBottom: 8 }}>
              <div className="qa-row">
                <strong>策略代码</strong>
                <ValidationBadge state={validating ? 'checking' : !validation ? 'idle' : validation.ok ? 'ok' : 'failed'} errorCount={validation?.errors.length} />
              </div>
              <div className="qa-row">
                <button className="qa-btn qa-btn--sm" onClick={() => void runValidation(draft.code, true)}>重新校验</button>
                <button className="qa-btn qa-btn--sm" onClick={() => void goChat('repair')}>AI 修复</button>
              </div>
            </div>
            <CodeEditor value={draft.code} onChange={(code) => setDraft({ ...draft, code })} errorLine={firstErrorLine} />
            {validation && !validation.ok && <ValidationErrors errors={validation.errors} />}
            <div className="qa-row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
              <button className="qa-btn" disabled={!dirty || saving} onClick={save}>{saving ? '保存中…' : '保存'}</button>
              <button className="qa-btn qa-btn--accent" disabled={running} onClick={startBacktest}>
                {running ? '提交中…' : '▶ 运行回测'}
              </button>
            </div>
          </div>
        </div>

        {/* ============ 右：运行与结果 ============ */}
        <div className="qa-split-pane">
          <div className="qa-card qa-card-pad">
            <div className="qa-row qa-row--between" style={{ flexWrap: 'wrap' }}>
              <div className="qa-row">
                <label htmlFor="run-select" className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>历史运行</label>
                <select
                  id="run-select"
                  className="qa-select"
                  style={{ width: 'auto', minWidth: 220 }}
                  value={selectedRunId ?? ''}
                  onChange={(e) => setSelectedRunId(e.target.value || null)}
                >
                  <option value="">未选择</option>
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {fmtDateTime(r.created_at)} · {RUN_STATUS_LABEL[r.status]}{r.metrics?.total_return != null ? ` · 总收益 ${(r.metrics.total_return * 100).toFixed(1)}%` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="qa-row" style={{ flexWrap: 'wrap' }}>
                {activeRun && <button className="qa-btn qa-btn--sm" onClick={cancelRun}>取消运行</button>}
                {runDetail && (
                  <>
                    <button className="qa-btn qa-btn--sm" onClick={() => void startBacktest()}>重新运行（当前参数）</button>
                    <button className="qa-btn qa-btn--sm" onClick={() => void goChat('optimize')}>AI 优化</button>
                    <button className="qa-btn qa-btn--sm" onClick={saveVersion}>保存版本</button>
                    <button
                      className="qa-btn qa-btn--sm"
                      disabled={runDetail.trades.length === 0}
                      onClick={() => void apiDownload(`/pandaApi/agent_quant/api/strategy-runs/${runDetail.id}/trades.csv`, `trades-${runDetail.id}.csv`)}
                    >
                      导出 CSV
                    </button>
                    <button
                      className="qa-btn qa-btn--sm"
                      disabled={runDetail.status !== 'succeeded'}
                      onClick={() => void apiDownload(`/pandaApi/agent_quant/api/strategy-runs/${runDetail.id}/report.pdf`, `report-${runDetail.id}.pdf`)}
                    >
                      导出 PDF
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {activeRun && (
            <RunProgress
              runId={activeRun.id}
              streamUrl={backtestProgressUrl(activeRun.id)}
              status={activeRun.status as RunStatus}
              startedAt={activeRun.created_at}
              onCancel={cancelRun}
            />
          )}

          {runLoading ? (
            <StateView state="loading" loadingText="加载运行详情…" />
          ) : runDetail ? (
            <>
              <ResultMetaBar run={runDetail} />
              {runDetail.error && <InlineNotice kind="danger">失败原因：{runDetail.error}</InlineNotice>}
              <MetricCards
                metrics={runDetail.metrics}
                extra={[
                  { label: '最终权益', value: fmtMoney(runDetail.account_summary?.final_equity ?? NaN) },
                  { label: '总手续费', value: fmtMoney(runDetail.account_summary?.total_fee ?? NaN) },
                ]}
              />
              <details open className="qa-card qa-card-pad">
                <summary>净值曲线（权益 vs 基准，含买卖标记）</summary>
                {runDetail.equity.length > 0 ? <EquityChart run={runDetail} /> : <p className="qa-muted">该运行无权益曲线数据。</p>}
              </details>

              <details open className="qa-card qa-card-pad">
                <summary>标的收益（点击行查看标的详情）</summary>
                {runDetail.symbol_performance.length === 0 ? (
                  <p className="qa-muted">该运行无标的数据（可能未产生交易）。</p>
                ) : (
                  <div className="qa-table-wrap">
                    <table className="qa-table" aria-label="标的收益表">
                      <thead>
                        <tr><th>标的</th><th>方向</th><th>已实现盈亏</th><th>浮动盈亏</th><th>手续费</th><th>净盈亏</th></tr>
                      </thead>
                      <tbody>
                        {runDetail.symbol_performance.map((s) => (
                          <tr key={s.symbol} tabIndex={0}
                              style={{ cursor: 'pointer' }}
                              onClick={() => setSymbolModal(s.symbol)}
                              onKeyDown={(e) => e.key === 'Enter' && setSymbolModal(s.symbol)}
                              aria-label={`查看 ${s.symbol} 详情`}>
                            <td className="qa-mono">{s.symbol}</td>
                            <td>{s.direction}</td>
                            <td className={trendClass(s.realized_pnl)}>{fmtMoney(s.realized_pnl)}</td>
                            <td className={trendClass(s.unrealized_pnl)}>{fmtMoney(s.unrealized_pnl)}</td>
                            <td>{fmtMoney(s.fee)}</td>
                            <td className={trendClass(s.net_pnl)}>{fmtMoney(s.net_pnl)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </details>

              <details className="qa-card qa-card-pad">
                <summary>交易时间线（{runDetail.trades.length} 笔）</summary>
                <TradesTable trades={runDetail.trades} />
              </details>

              <details className="qa-card qa-card-pad">
                <summary>策略日志（{runDetail.log.length} 条）</summary>
                <LogViewer logs={runDetail.log} />
              </details>

              <details className="qa-card qa-card-pad">
                <summary>本次运行参数快照</summary>
                <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
                  区间 {fmtCompactDate(runDetail.params.period_start)} ~ {fmtCompactDate(runDetail.params.period_end)} · 初始资金 {fmtMoney(runDetail.params.init_cash, 0)} · 基准 {runDetail.params.benchmark}
                </p>
                <CodeEditor value={runDetail.code} readOnly ariaLabel="本次运行代码快照" />
              </details>
            </>
          ) : (
            <StateView state="empty" emptyText="该策略尚未运行回测；先在左侧保存并通过校验，然后点击“运行回测”。">
              <button className="qa-btn qa-btn--sm" onClick={startBacktest}>▶ 运行第一次回测</button>
            </StateView>
          )}
        </div>
      </div>

      {versionOpen && (
        <VersionHistoryModal
          title={strategy.name}
          versions={versions}
          loading={versionsLoading}
          error={null}
          onRefresh={loadVersions}
          onRename={async (vid, name) => {
            try {
              await strategyApi.patchVersion(id, vid, name);
              loadVersions();
            } catch (e) { uiActions.error((e as Error).message); }
          }}
          onRestore={async (vid) => {
            const ok = await uiActions.confirm({
              title: '恢复版本',
              body: '将以该版本覆盖当前策略代码与参数（生成新修订号）。当前未保存修改将丢失。',
              confirmText: '恢复',
            });
            if (!ok) return;
            try {
              await strategyApi.restoreVersion(id, vid);
              uiActions.success('版本已恢复');
              loadAsset();
            } catch (e) { uiActions.error((e as Error).message); }
          }}
          onDelete={async (vid) => {
            try {
              await strategyApi.deleteVersion(id, vid);
              uiActions.success('版本已删除');
              loadVersions();
            } catch (e) { uiActions.error((e as Error).message); }
          }}
          onClose={() => setVersionOpen(false)}
        />
      )}

      {symbolModal && runDetail && (
        <SymbolDetailModal
          symbol={symbolModal}
          market={strategy.market}
          trades={runDetail.trades}
          periodRange={{ start: runDetail.params.period_start, end: runDetail.params.period_end }}
          onClose={() => setSymbolModal(null)}
        />
      )}
    </div>
  );
}

export { fmtNum };
