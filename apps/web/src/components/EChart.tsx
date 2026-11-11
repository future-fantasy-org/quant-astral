// ECharts 通用封装：初始化 / 更新 option / 尺寸自适应 / 主题联动 / 卸载释放
import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { useStore } from '../stores/createStore';
import { prefsStore } from '../stores/prefs';

/** 当前主题的图表基础色（图表需随主题同步覆盖，UI 规格 §3.2） */
export function chartThemeColors() {
  const style = getComputedStyle(document.documentElement);
  const v = (name: string) => style.getPropertyValue(name).trim();
  return {
    axis: v('--qa-chart-axis'),
    grid: v('--qa-chart-grid'),
    text: v('--qa-text-secondary'),
    up: v('--qa-up'),
    down: v('--qa-down'),
    accent: v('--qa-chart-line'),
    benchmark: v('--qa-chart-benchmark'),
    surface: v('--qa-surface'),
  };
}

export function EChart({
  option,
  height = 300,
  onReady,
  ariaLabel,
}: {
  option: echarts.EChartsOption;
  height?: number | string;
  onReady?: (chart: echarts.ECharts) => void;
  /** 图表的可访问名称；图表应同时有文本替代（§6） */
  ariaLabel?: string;
}) {
  const elRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const { theme, fontSize } = useStore(prefsStore);

  useEffect(() => {
    if (!elRef.current) return;
    const chart = echarts.init(elRef.current);
    chartRef.current = chart;
    onReady?.(chart);
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(elRef.current);
    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 主题/字号变化时重建基础样式
  useEffect(() => {
    const c = chartThemeColors();
    chartRef.current?.setOption({
      textStyle: { color: c.text, fontFamily: 'var(--qa-font-family)' },
      color: [c.accent, c.benchmark, c.up, c.down, '#8b5cf6', '#f59e0b'],
    } as echarts.EChartsOption);
  }, [theme, fontSize]);

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: false });
  }, [option]);

  return (
    <div
      ref={elRef}
      role="img"
      aria-label={ariaLabel ?? '图表'}
      style={{ width: '100%', height: typeof height === 'number' ? `${height}px` : height }}
    />
  );
}
