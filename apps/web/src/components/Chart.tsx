import { useEffect, useRef } from 'react'
import * as echarts from 'echarts'
import { cn } from '@/lib/utils'

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888'
}

export interface ChartProps {
  option: echarts.EChartsOption
  height?: number | string
  className?: string
}

function themed(option: echarts.EChartsOption): echarts.EChartsOption {
  return {
    textStyle: { fontFamily: 'Inter, PingFang SC, system-ui, sans-serif', color: cssVar('--qa-chart-text') },
    ...option,
  }
}

/** ECharts 通用封装：自动跟随明暗主题与容器尺寸 */
export function Chart({ option, height = 300, className }: ChartProps) {
  const elRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const optionRef = useRef(option)
  optionRef.current = option

  useEffect(() => {
    const el = elRef.current
    if (!el) return
    const chart = echarts.init(el)
    chartRef.current = chart
    chart.setOption(themed(optionRef.current))
    const ro = new ResizeObserver(() => chart.resize())
    ro.observe(el)
    const mo = new MutationObserver(() => {
      if (chartRef.current) chartRef.current.setOption(themed(optionRef.current))
    })
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-fontsize'] })
    return () => {
      ro.disconnect()
      mo.disconnect()
      chart.dispose()
      chartRef.current = null
    }
  }, [])

  useEffect(() => {
    chartRef.current?.setOption(themed(option))
  }, [option])

  return <div ref={elRef} className={cn('w-full', className)} style={{ height: typeof height === 'number' ? `${height}px` : height }} />
}

/** 主题色（随明暗切换需在渲染时读取） */
export const chartColors = {
  get accent() { return cssVar('--qa-accent') },
  get up() { return cssVar('--qa-up') },
  get down() { return cssVar('--qa-down') },
  get line() { return cssVar('--qa-chart-line') },
  get text() { return cssVar('--qa-chart-text') },
}

export const seriesPalette = ['#6a51cf', '#2f9e8f', '#c9a24b', '#5a8fd6', '#c76b95', '#8b9c46', '#a27052', '#7a7f9e']
