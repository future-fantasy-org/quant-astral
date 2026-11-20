/*
 * ECharts 轻包装（按需注册 + 主题跟随 + 自适应 resize）。
 * 行情 K 线 / 分钟权益 / 绩效双图共用；仿真页从 '@/pages/market/echart' 引用。
 */
import * as React from 'react'
import * as echarts from 'echarts/core'
import { BarChart, CandlestickChart, LineChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { cn } from '@/lib/utils'

echarts.use([
  BarChart,
  CandlestickChart,
  LineChart,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  CanvasRenderer,
])

export type { EChartsCoreOption } from 'echarts/core'

/** 读 CSS 语义变量作为图表色（暗色主题自动跟随） */
export function cssColor(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

/** 涨跌色（A 股惯例：涨红跌绿） */
export function upColor(): string {
  return cssColor('--negative', '#a4374c')
}

export function downColor(): string {
  return cssColor('--positive', '#247054')
}

export function EChart({
  option,
  className,
}: {
  option: echarts.EChartsCoreOption
  className?: string
}) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const chartRef = React.useRef<echarts.ECharts | null>(null)
  const optionRef = React.useRef(option)
  optionRef.current = option

  React.useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const chart = echarts.init(host)
    chartRef.current = chart

    const resize = () => chart.resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host)

    // 主题切换（html[data-theme] 变化）时用当前 option 重绘，颜色变量重新读取
    const themeObserver = new MutationObserver(() => {
      chart.setOption(optionRef.current, true)
      chart.resize()
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-size'],
    })

    return () => {
      observer.disconnect()
      themeObserver.disconnect()
      chart.dispose()
      chartRef.current = null
    }
  }, [])

  React.useEffect(() => {
    chartRef.current?.setOption(option, true)
  }, [option])

  return <div ref={hostRef} className={cn('h-full w-full', className)} />
}
