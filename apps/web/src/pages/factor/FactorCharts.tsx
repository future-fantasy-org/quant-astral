// 因子分析结果视图：分组累计收益主图、IC 系列图组、多空收益、最新因子值表
// 次要视图默认折叠（UI 规格 §4.4 分层披露）
import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { EChart } from '../../components/EChart';
import type { FactorData } from '../../lib/factorApi';
import { fmtNum, fmtPct, fmtDate } from '../../lib/format';

/** 分组累计收益主图 */
export function GroupReturnChart({ data }: { data: FactorData }) {
  const option = useMemo<EChartsOption>(() => {
    const groups = data.group_return;
    return {
      tooltip: { trigger: 'axis' },
      legend: { data: groups.map((g) => `第${g.group}组`) },
      grid: { left: 56, right: 16, top: 34, bottom: 26 },
      xAxis: { type: 'category', data: groups[0]?.cumulative.map((c) => c.ts.slice(0, 10)) ?? [] },
      yAxis: { type: 'value' },
      series: groups.map((g) => ({
        name: `第${g.group}组`,
        type: 'line',
        showSymbol: false,
        data: g.cumulative.map((c) => Number(c.value.toFixed(4))),
      })),
    };
  }, [data]);
  const summary = data.group_return
    .map((g) => `第${g.group}组 ${(g.cumulative[g.cumulative.length - 1]?.value ?? 0).toFixed(3)}`)
    .join('；');
  return (
    <section aria-label="分组累计收益">
      <EChart option={option} height={300} ariaLabel="分组累计收益曲线" />
      <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>期末累计收益（文本替代）：{summary}</p>
    </section>
  );
}

/** IC / RankIC 序列 */
export function IcSeriesChart({ data }: { data: FactorData }) {
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { trigger: 'axis' },
    legend: { data: ['IC', 'RankIC'] },
    grid: { left: 48, right: 16, top: 34, bottom: 26 },
    xAxis: { type: 'category', data: data.ic_charts.series.map((s) => s.ts.slice(0, 10)) },
    yAxis: { type: 'value' },
    series: [
      { name: 'IC', type: 'bar', data: data.ic_charts.series.map((s) => Number(s.ic.toFixed(4))) },
      { name: 'RankIC', type: 'line', showSymbol: false, data: data.ic_charts.series.map((s) => Number(s.rank_ic.toFixed(4))) },
    ],
  }), [data]);
  return <EChart option={option} height={220} ariaLabel="IC 与 RankIC 序列图" />;
}

/** IC 分布直方图 */
export function IcDistributionChart({ data }: { data: FactorData }) {
  const option = useMemo<EChartsOption>(() => ({
    tooltip: {},
    grid: { left: 48, right: 16, top: 20, bottom: 26 },
    xAxis: { type: 'category', data: data.ic_charts.distribution.ic_bins.map((b) => b.toFixed(2)) },
    yAxis: { type: 'value', name: '次数' },
    series: [{ type: 'bar', data: data.ic_charts.distribution.ic_counts, name: 'IC 分布' }],
  }), [data]);
  return <EChart option={option} height={200} ariaLabel="IC 分布直方图" />;
}

/** IC 衰减 / 自相关 */
export function LagChart({ points, label }: { points: { lag: number; value: number }[]; label: string }) {
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { trigger: 'axis' },
    grid: { left: 48, right: 16, top: 20, bottom: 26 },
    xAxis: { type: 'category', name: 'lag', data: points.map((p) => p.lag) },
    yAxis: { type: 'value' },
    series: [{ type: 'line', data: points.map((p) => Number(p.value.toFixed(4))), name: label }],
  }), [points, label]);
  return <EChart option={option} height={200} ariaLabel={label} />;
}

/** 多空与超额收益 */
export function LongShortChart({ data }: { data: FactorData }) {
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { trigger: 'axis' },
    legend: { data: ['多头', '空头', '多空'] },
    grid: { left: 56, right: 16, top: 34, bottom: 26 },
    xAxis: { type: 'category', data: data.return_chart.long.map((p) => p.ts.slice(0, 10)) },
    yAxis: { type: 'value' },
    series: [
      { name: '多头', type: 'line', showSymbol: false, data: data.return_chart.long.map((p) => p.value) },
      { name: '空头', type: 'line', showSymbol: false, data: data.return_chart.short.map((p) => p.value) },
      { name: '多空', type: 'line', showSymbol: false, lineStyle: { width: 2 }, data: data.return_chart.long_short.map((p) => p.value) },
    ],
  }), [data]);
  return <EChart option={option} height={240} ariaLabel="多空组合与超额收益曲线" />;
}

/** 最新因子值表 */
export function TopFactorTable({ data }: { data: FactorData }) {
  if (data.last_date_top_factor.length === 0) {
    return <p className="qa-muted">无最新因子值数据。</p>;
  }
  return (
    <div className="qa-table-wrap">
      <table className="qa-table" aria-label="最新因子值（前 20）">
        <thead><tr><th>标的</th><th>名称</th><th>因子值</th></tr></thead>
        <tbody>
          {data.last_date_top_factor.slice(0, 20).map((r, i) => (
            <tr key={i}>
              <td className="qa-mono">{r.symbol}</td>
              <td>{r.name}</td>
              <td className={r.value > 0 ? 'qa-num--up' : r.value < 0 ? 'qa-num--down' : ''}>{fmtNum(r.value, 4)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 核心指标（因子口径） */
export function FactorMetricCards({ data }: { data: FactorData }) {
  const items = [
    { label: 'IC 均值', value: fmtNum(data.ic_mean, 4) },
    { label: 'IC 标准差', value: fmtNum(data.ic_std, 4) },
    { label: 'ICIR', value: fmtNum(data.icir, 3) },
    { label: 'RankIC 均值', value: fmtNum(data.rank_ic_mean, 4) },
    { label: '显著性 p 值', value: fmtNum(data.significance_p, 4) },
    { label: '单调性', value: fmtNum(data.monotonicity, 3) },
    { label: '多空年化', value: fmtPct(data.long_short_annual) },
    { label: '多空夏普', value: fmtNum(data.long_short_sharpe, 2) },
    { label: '多空最大回撤', value: fmtPct(data.long_short_max_dd) },
  ];
  return (
    <div className="qa-metric-grid" role="list" aria-label="因子核心指标">
      {items.map((m) => (
        <div key={m.label} className="qa-card qa-metric-card" role="listitem">
          <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{m.label}</span>
          <strong style={{ fontSize: 'var(--qa-fs-lead)' }}>{m.value}</strong>
        </div>
      ))}
    </div>
  );
}

export { fmtDate };
