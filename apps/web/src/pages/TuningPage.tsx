// 调优任务：左策略列表 + 右任务详情（候选净值对比、参数/指标表、
// 应用参数确认（覆盖 STRATEGY_PARAMS 提示 + unused_params 警告）、取消、重新发起）
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { tuningApi, type TuningStrategyItem, type TuningTask } from '../lib/tuningApi';
import { EChart } from '../components/EChart';
import { InlineNotice, Modal, PageHeader, StateView } from '../components/common';
import { fmtPct, fmtNum, fmtDateTime, trendClass } from '../lib/format';
import { uiActions } from '../stores/ui';
import { MARKET_LABEL, RUN_STATUS_LABEL } from '../types/api';
import './TuningPage.css';

/** 候选净值对比图 */
function CandidateEquityChart({ task }: { task: TuningTask }) {
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { trigger: 'axis' },
    legend: { type: 'scroll', data: task.candidates.map((_, i) => `候选${i + 1}`) },
    grid: { left: 56, right: 16, top: 34, bottom: 26 },
    xAxis: { type: 'category', data: task.candidates[0]?.equity_thumbnail?.map((e) => e.ts.slice(5, 10)) ?? [] },
    yAxis: { type: 'value', scale: true },
    series: task.candidates.map((c, i) => ({
      name: `候选${i + 1}`,
      type: 'line',
      showSymbol: false,
      lineStyle: { width: i === 0 ? 2 : 1, type: i === 0 ? 'solid' : 'dashed' },
      data: c.equity_thumbnail?.map((e) => e.equity) ?? [],
    })),
  }), [task]);
  return <EChart option={option} height={260} ariaLabel="候选组合净值对比曲线" />;
}

export function TuningPage() {
  const [strategies, setStrategies] = useState<TuningStrategyItem[]>([]);
  const [strategiesState, setStrategiesState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [market, setMarket] = useState('');
  const [q, setQ] = useState('');
  const [selectedStrategy, setSelectedStrategy] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TuningTask[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [task, setTask] = useState<TuningTask | null>(null);
  const [taskLoading, setTaskLoading] = useState(false);
  const [applyCandidate, setApplyCandidate] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  // 重新发起表单
  const [objective, setObjective] = useState('sharpe');
  const [paramSpaceText, setParamSpaceText] = useState('{"window": [5, 10, 20], "threshold": [0.01, 0.02]}');
  const [maxCandidates, setMaxCandidates] = useState(12);

  const loadStrategies = useCallback(() => {
    setStrategiesState('loading');
    tuningApi
      .strategiesPage({ market: market || undefined, q: q || undefined })
      .then((p) => {
        setStrategies(p.items);
        setStrategiesState(p.items.length === 0 ? 'empty' : 'success');
        setSelectedStrategy((prev) => (prev && p.items.some((x) => x.strategy_id === prev) ? prev : p.items[0]?.strategy_id ?? null));
      })
      .catch(() => setStrategiesState('error'));
  }, [market, q]);

  useEffect(() => {
    const t = window.setTimeout(loadStrategies, 250);
    return () => window.clearTimeout(t);
  }, [loadStrategies]);

  const loadTasks = useCallback(() => {
    if (!selectedStrategy) { setTasks([]); return; }
    tuningApi
      .tasks(selectedStrategy)
      .then((items) => {
        setTasks(items);
        setSelectedTaskId((prev) => (prev && items.some((x) => x.id === prev) ? prev : items[0]?.id ?? null));
      })
      .catch(() => setTasks([]));
  }, [selectedStrategy]);

  useEffect(() => { loadTasks(); }, [loadTasks]);

  const refreshTask = useCallback(() => {
    if (!selectedTaskId) { setTask(null); return; }
    setTaskLoading(true);
    tuningApi
      .detail(selectedTaskId)
      .then(setTask)
      .catch((e) => uiActions.error((e as Error).message))
      .finally(() => setTaskLoading(false));
  }, [selectedTaskId]);

  useEffect(() => { refreshTask(); }, [refreshTask]);

  // 运行中任务轮询
  useEffect(() => {
    if (!task || ['succeeded', 'failed', 'cancelled'].includes(task.status)) return;
    const t = window.setInterval(refreshTask, 5000);
    return () => window.clearInterval(t);
  }, [task, refreshTask]);

  const createTask = async () => {
    if (!selectedStrategy) return;
    let paramSpace: Record<string, number[]>;
    try {
      paramSpace = JSON.parse(paramSpaceText);
    } catch {
      uiActions.error('参数空间必须是合法 JSON（如 {"window": [5, 10]}）');
      return;
    }
    try {
      await tuningApi.create(selectedStrategy, { objective, param_space: paramSpace, max_candidates: maxCandidates });
      uiActions.success('调优任务已创建（基准 1 组 + 候选 N 组）');
      setCreateOpen(false);
      loadTasks();
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  const applyParams = async () => {
    if (!applyCandidate || !task) return;
    try {
      const resp = await tuningApi.apply(applyCandidate);
      uiActions.success(`参数已写入 STRATEGY_PARAMS（新修订 r${resp.revision}）。注意：应用参数 ≠ 保存版本`);
      setApplyCandidate(null);
      refreshTask();
    } catch (e) {
      uiActions.error((e as Error).message);
      if ((e as { code?: number }).code === 40901) {
        uiActions.toast('源代码已变更（source_code_hash 冲突），请刷新任务后重试', 'error');
      }
    }
  };

  const candidate = task?.candidates.find((c) => c.run_id === applyCandidate);
  const paramKeys = useMemo(() => Object.keys(task?.candidates[0]?.candidate_params ?? {}), [task]);

  return (
    <div className="qa-page">
      <PageHeader
        title="调优任务"
        desc="参数组合搜索与候选比较；应用参数将写回 STRATEGY_PARAMS，与保存版本是两步操作。"
        actions={selectedStrategy ? <button className="qa-btn qa-btn--primary" onClick={() => setCreateOpen(true)}>＋ 发起调优</button> : null}
      />

      <div className="qa-row" style={{ marginBottom: 14 }}>
        <select className="qa-select" style={{ width: 'auto' }} value={market} aria-label="市场筛选" onChange={(e) => setMarket(e.target.value)}>
          <option value="">全部市场</option>
          <option value="stock">股票</option>
          <option value="futures">期货</option>
        </select>
        <input className="qa-input" style={{ maxWidth: 220 }} placeholder="搜索策略" value={q} aria-label="策略搜索" onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="qa-split">
        {/* 左：策略列表 */}
        <div className="qa-split-pane" style={{ flex: '0 0 280px' }}>
          <div className="qa-card" style={{ padding: 6, maxHeight: '70vh', overflowY: 'auto' }} role="list" aria-label="策略列表">
            <StateView state={strategiesState} error="策略加载失败" onRetry={loadStrategies} emptyText="暂无调优记录">
              {strategies.map((s) => (
                <button key={s.strategy_id} role="listitem" className={`qa-history-asset ${selectedStrategy === s.strategy_id ? 'qa-history-asset--active' : ''}`} onClick={() => setSelectedStrategy(s.strategy_id)}>
                  <span className="qa-row qa-row--between">
                    <strong>{s.name}</strong>
                    <span className="qa-badge">{MARKET_LABEL[s.market]}</span>
                  </span>
                  <span className="qa-muted" style={{ fontSize: 11 }}>优化 {s.run_count} 次 · {fmtDateTime(s.last_run_at)}</span>
                </button>
              ))}
            </StateView>
          </div>
        </div>

        {/* 右：任务详情 */}
        <div className="qa-split-pane">
          <div className="qa-row" style={{ marginBottom: 8 }}>
            <label htmlFor="tuning-select" className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>调优历史</label>
            <select id="tuning-select" className="qa-select" style={{ width: 'auto', minWidth: 200 }} value={selectedTaskId ?? ''} onChange={(e) => setSelectedTaskId(e.target.value || null)}>
              <option value="">未选择</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>{t.id.slice(0, 8)} · {t.objective} · {RUN_STATUS_LABEL[t.status]}</option>
              ))}
            </select>
            {task && !['succeeded', 'failed', 'cancelled'].includes(task.status) && (
              <button className="qa-btn qa-btn--sm" onClick={async () => {
                try { await tuningApi.cancel(task.id); uiActions.success('取消请求已受理'); refreshTask(); }
                catch (e) { uiActions.error((e as Error).message); }
              }}>取消任务</button>
            )}
            <button className="qa-btn qa-btn--sm" onClick={refreshTask}>⟳ 刷新</button>
          </div>

          {taskLoading && !task ? (
            <StateView state="loading" loadingText="加载任务详情…" />
          ) : task ? (
            <>
              <div className="qa-card qa-card-pad">
                <div className="qa-row qa-row--between" style={{ flexWrap: 'wrap' }}>
                  <span className={`qa-status qa-status--${task.status}`}>{RUN_STATUS_LABEL[task.status]}</span>
                  <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
                    目标：{task.objective} · 候选进度：{task.finished}/{task.total}
                  </span>
                </div>
                {task.unused_params && task.unused_params.length > 0 && (
                  <InlineNotice kind="warning">
                    以下候选参数未在代码（STRATEGY_PARAMS 字面量之外）或引擎默认路径中被引用，调整它们可能不影响结果：{task.unused_params.join('、')}
                  </InlineNotice>
                )}
              </div>

              {task.candidates.some((c) => c.equity_thumbnail?.length) && (
                <details open className="qa-card qa-card-pad">
                  <summary>候选组合净值对比（虚线=候选，实线=基准组）</summary>
                  <CandidateEquityChart task={task} />
                </details>
              )}

              <div className="qa-card qa-card-pad">
                <strong>参数与指标比较</strong>
                <div className="qa-table-wrap" style={{ marginTop: 8 }}>
                  <table className="qa-table" aria-label="候选参数与指标">
                    <thead>
                      <tr>
                        <th>#</th><th>状态</th>
                        {paramKeys.map((k) => <th key={k}>{k}</th>)}
                        <th>目标值</th><th>总收益</th><th>夏普</th><th>回撤</th><th>索提诺</th><th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {task.candidates.map((c, i) => (
                        <tr key={c.run_id}>
                          <td>{i === 0 ? '基准' : i}</td>
                          <td><span className={`qa-status qa-status--${c.status}`}>{RUN_STATUS_LABEL[c.status]}</span></td>
                          {paramKeys.map((k) => <td key={k} className="qa-mono">{c.candidate_params[k] ?? '—'}</td>)}
                          <td>{c.objective_value != null ? fmtNum(c.objective_value) : '不可得'}</td>
                          <td className={trendClass(c.metrics?.total_return)}>{c.metrics ? fmtPct(c.metrics.total_return) : '—'}</td>
                          <td>{c.metrics ? fmtNum(c.metrics.sharpe) : '—'}</td>
                          <td>{c.metrics ? fmtPct(c.metrics.max_drawdown) : '—'}</td>
                          <td>{c.metrics ? fmtNum(c.metrics.sortino) : '—'}</td>
                          <td>
                            {c.status === 'succeeded' && !c.applied_at ? (
                              <button className="qa-btn qa-btn--sm" onClick={() => setApplyCandidate(c.run_id)}>应用此参数</button>
                            ) : c.applied_at ? (
                              <span className="qa-badge qa-badge--accent">已应用</span>
                            ) : (
                              <span className="qa-muted" style={{ fontSize: 11 }}>未完成</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <StateView state="empty" emptyText="该策略尚无调优任务；点击右上角“发起调优”。" />
          )}
        </div>
      </div>

      {/* 应用参数确认弹窗 */}
      {applyCandidate && candidate && (
        <Modal
          title="应用候选参数"
          onClose={() => setApplyCandidate(null)}
          footer={
            <>
              <button className="qa-btn" onClick={() => setApplyCandidate(null)}>取消</button>
              <button className="qa-btn qa-btn--primary" onClick={applyParams}>确认应用</button>
            </>
          }
        >
          <InlineNotice kind="warning">
            应用将把以下候选参数写入策略代码中的 STRATEGY_PARAMS 字典字面量（其余键保留），并生成新修订号。
            应用参数 ≠ 保存版本；如需可回退，请应用后另行保存版本。
          </InlineNotice>
          <table className="qa-table" style={{ marginTop: 12 }} aria-label="将被覆盖的参数">
            <thead><tr><th>参数</th><th>候选值</th><th>当前值</th></tr></thead>
            <tbody>
              {Object.entries(candidate.candidate_params).map(([k, v]) => (
                <tr key={k}>
                  <td className="qa-mono">{k}</td>
                  <td className="qa-mono">{v}</td>
                  <td className="qa-mono">{String(task?.source_params?.[k] ?? '—')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {task?.unused_params && task.unused_params.length > 0 && (
            <p style={{ color: 'var(--qa-warning)', fontSize: 'var(--qa-fs-caption)' }}>
              警告：{task.unused_params.join('、')} 未被代码引用，应用后可能不产生实际影响。
            </p>
          )}
        </Modal>
      )}

      {/* 发起调优弹窗 */}
      {createOpen && selectedStrategy && (
        <Modal
          title="发起参数调优"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button className="qa-btn" onClick={() => setCreateOpen(false)}>取消</button>
              <button className="qa-btn qa-btn--primary" onClick={createTask}>创建任务</button>
            </>
          }
        >
          <div className="qa-field">
            <label htmlFor="tu-obj">优化目标</label>
            <select id="tu-obj" className="qa-select" value={objective} onChange={(e) => setObjective(e.target.value)}>
              <option value="sharpe">夏普比率</option>
              <option value="total_return">总收益</option>
              <option value="calmar">卡玛比率</option>
            </select>
          </div>
          <div className="qa-field">
            <label htmlFor="tu-space">参数空间（JSON：参数名 → 候选值数组）</label>
            <textarea id="tu-space" className="qa-textarea qa-mono" rows={5} value={paramSpaceText} onChange={(e) => setParamSpaceText(e.target.value)} />
          </div>
          <div className="qa-field">
            <label htmlFor="tu-max">候选数量上限（≤63，另有 1 组基准）</label>
            <input id="tu-max" className="qa-input" type="number" min={1} max={63} value={maxCandidates} onChange={(e) => setMaxCandidates(Number(e.target.value))} />
          </div>
          <InlineNotice kind="info">调优不修改策略逻辑；应用与保存版本是两步操作。任务默认不自动应用任何候选。</InlineNotice>
        </Modal>
      )}
    </div>
  );
}
