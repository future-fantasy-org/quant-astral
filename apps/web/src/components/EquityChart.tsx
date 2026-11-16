import { useMemo } from 'react'
import { Chart, chartColors } from './Chart'
import type { EquityPoint } from '@/types/api'

/** 净值曲线：策略权益 + 基准双线 + 区间缩放 */
export function EquityChart({ data, height = 320 }: { data: EquityPoint[]; height?: number }) {
  const option = useMemo(() => {
    const ts = data.map((d) => d.ts.slice(0, 10))
    const base0 = data[0]?.equity ?? 1
    const bench0 = data[0]?.benchmark ?? base0
    const equity = data.map((d) => +(d.equity / base0).toFixed(4))
    const benchmark = data.some((d) => d.benchmark != null) ? data.map((d) => +((d.benchmark ?? bench0) / bench0).toFixed(4)) : []
    return {
      grid: { left: 8, right: 12, top: 28, bottom: 44, containLabel: true },
      tooltip: {
        trigger: 'axis' as const,
        valueFormatter: (v: unknown) => Number(v).toFixed(4),
      },
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: chartColors.text, fontSize: 11 },
        data: benchmark.length ? ['策略净值', '基准净值'] : ['策略净值'],
      },
      xAxis: {
        type: 'category' as const,
        data: ts,
        boundaryGap: false,
        axisLine: { lineStyle: { color: chartColors.line } },
        axisLabel: { color: chartColors.text, fontSize: 10 },
      },
      yAxis: {
        type: 'value' as const,
        scale: true,
        axisLabel: { color: chartColors.text, fontSize: 10, formatter: (v: number) => v.toFixed(2) },
        splitLine: { lineStyle: { color: chartColors.line } },
      },
      dataZoom: [
        { type: 'inside' as const, start: 0, end: 100 },
        { type: 'slider' as const, height: 16, bottom: 6, borderColor: chartColors.line, textStyle: { color: chartColors.text, fontSize: 9 } },
      ],
      series: [
        {
          name: '策略净值',
          type: 'line' as const,
          data: equity,
          showSymbol: false,
          lineStyle: { width: 1.8, color: chartColors.accent },
          itemStyle: { color: chartColors.accent },
          areaStyle: { opacity: 0.06 },
        },
        ...(benchmark.length
          ? [
              {
                name: '基准净值',
                type: 'line' as const,
                data: benchmark,
                showSymbol: false,
                lineStyle: { width: 1.2, color: '#c9a24b', type: 'dashed' as const },
                itemStyle: { color: '#c9a24b' },
              },
            ]
          : []),
      ],
    }
  }, [data])

  return <Chart option={option} height={height} />
}
