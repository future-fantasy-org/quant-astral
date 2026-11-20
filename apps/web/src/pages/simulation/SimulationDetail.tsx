/*
 * 仿真盘详情页（/simulation/:id）——对齐 prototype/sol-6.2 market.js 仿真详情 +
 * 契约 §6 交易数据（/pandaApi/poc/trade/simulation-accounts/{id}/**）与绩效分析。
 * 控制条（启动/停止/重启/编辑/删除）+ 资金摘要（股票/期货卡组）+ 分钟权益曲线 +
 * tabs 持仓|委托|成交|日志|策略源码 + 绩效分析（净值回撤双图、指标表、月度热力、归因）。
 */
import * as React from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, downloadFile } from '@/lib/api'
import { formatAmount, formatDateTime, formatPercent, formatPrice, toMinus } from '@/lib/format'
import { Icon } from '@/lib/icons'
import { fmtBig, MARKET_LABEL, MetricGrid, upDownClass } from '@/pages/market/Market'
import { cssColor, downColor, EChart } from '@/pages/market/echart'
import type { EChartsCoreOption } from '@/pages/market/echart'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Empty } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { SelectContent, SelectItem, SelectRoot, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { DataTable, Table, Td, Th, Tr } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/components/ui/toast'
import { useAppStore } from '@/store/app'
import { cn } from '@/lib/utils'
import type {
  DrawdownPoint,
  FuturesFunds,
  PerfCurvePoint,
  PerfDailyRow,
  PerfMonthlyReturn,
  PerformanceResponse,
  SimAccountDetail,
  SimCurveBar,
  SimLogItem,
  SimOrder,
  SimPosition,
  SimTrade,
  StockFunds,
  StrategyVersionRef,
  VersionedStrategy,
} from '@/types/api'
import { SimStatusBadge, tradingStatusInfo } from './Simulation'

// ---------- 数据归一化（历史踩坑：字段形状兼容） ----------

function drawdownSeries(perf: PerformanceResponse | null): DrawdownPoint[] {
  const raw = perf?.drawdown
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw.series)) return raw.series
  return []
}

function toArray<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

// ---------- 绩效图 ----------

function buildPerfOption(args: {
  equity: PerfCurvePoint[]
  drawdown: DrawdownPoint[]
  theme: string
}): EChartsCoreOption {
  const { equity, drawdown, theme } = args
  void theme // 依赖项：主题切换时重建 option 重新读 CSS 变量
  const ink = cssColor('--muted', '#646778')
  const lineColor = cssColor('--line', '#e6e6ef')
  const accent = cssColor('--accent', '#6348ca')
  const down = downColor()

  const categories = equity.map((p) => (p.ts.length > 10 ? `${p.ts.slice(5, 10)} ${p.ts.slice(11, 16)}` : p.ts.slice(5)))
  const hasDd = drawdown.length > 0

  const grids: object[] = [{ left: 74, right: 20, top: 34, height: hasDd ? 210 : 300 }]
  const xAxes: object[] = [
    { type: 'category', data: categories, boundaryGap: false, axisLine: { lineStyle: { color: lineColor } }, axisTick: { show: false }, axisLabel: { color: ink, fontSize: 11 } },
  ]
  const yAxes: object[] = [
    {
      type: 'value',
      scale: true,
      axisLabel: { color: ink, fontSize: 11, formatter: (v: number) => formatAmount(v, 0) },
      splitLine: { lineStyle: { color: lineColor, type: 'dashed' as const } },
    },
  ]
  const series: object[] = [
    {
      name: '净值',
      type: 'line',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data: equity.map((p) => p.equity),
      showSymbol: false,
      lineStyle: { color: accent, width: 1.9 },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0, y: 0, x2: 0, y2: 1,
          colorStops: [
            { offset: 0, color: cssColor('--artifact-border', '#e5dcfa') },
            { offset: 1, color: cssColor('--paper', '#fff') },
          ],
        },
      },
    },
  ]
  if (hasDd) {
    grids.push({ left: 74, right: 20, top: 290, height: 110 })
    xAxes.push({ type: 'category', data: drawdown.map((p) => (p.ts.length > 10 ? `${p.ts.slice(5, 10)} ${p.ts.slice(11, 16)}` : p.ts.slice(5))), boundaryGap: false, axisLine: { lineStyle: { color: lineColor } }, axisTick: { show: false }, axisLabel: { color: ink, fontSize: 11 } })
    yAxes.push({
      type: 'value',
      max: 0,
      axisLabel: { color: ink, fontSize: 11, formatter: (v: number) => `${(v * 100).toFixed(1)}%` },
      splitLine: { lineStyle: { color: lineColor, type: 'dashed' as const } },
    })
    series.push({
      name: '回撤',
      type: 'line',
      xAxisIndex: 1,
      yAxisIndex: 1,
      data: drawdown.map((p) => p.drawdown),
      showSymbol: false,
      lineStyle: { color: down, width: 1.4 },
      areaStyle: { color: down, opacity: 0.18 },
    })
  }

  return {
    backgroundColor: 'transparent',
    animation: false,
    axisPointer: hasDd ? { link: [{ xAxisIndex: 'all' as const }] } : undefined,
    tooltip: {
      trigger: 'axis',
      backgroundColor: cssColor('--paper', '#fff'),
      borderColor: lineColor,
      textStyle: { color: cssColor('--ink', '#212332'), fontSize: 12 },
      formatter: (raw: unknown) => {
        const params = Array.isArray(raw) ? raw : [raw]
        const first = params[0] as { dataIndex?: number; seriesIndex?: number } | undefined
        const idx = first?.dataIndex ?? 0
        const rows: string[] = []
        const eqPoint = equity[idx]
        if (eqPoint) {
          rows.push(`<b>${eqPoint.ts.replace('T', ' ').slice(0, 16)}</b>`)
          rows.push(`净值 ${formatAmount(eqPoint.equity)}${eqPoint.return_pct != null ? ` · 收益 ${formatPercent(eqPoint.return_pct, 2, true)}` : ''}`)
        }
        const ddPoint = drawdown[idx]
        if (ddPoint && hasDd) rows.push(`回撤 ${formatPercent(ddPoint.drawdown, 2)}`)
        return rows.join('<br/>')
      },
    },
    grid: grids,
    xAxis: xAxes,
    yAxis: yAxes,
    dataZoom: [
      { type: 'inside', xAxisIndex: xAxes.map((_, i) => i), start: 0, end: 100 },
      { type: 'slider', xAxisIndex: xAxes.map((_, i) => i), bottom: 6, height: 16, borderColor: lineColor, textStyle: { color: ink, fontSize: 10 } },
    ],
    series,
  }
}

function buildEquityCurveOption(bars: SimCurveBar[]): EChartsCoreOption {
  const ink = cssColor('--muted', '#646778')
  const lineColor = cssColor('--line', '#e6e6ef')
  const accent = cssColor('--accent', '#6348ca')
  return {
    backgroundColor: 'transparent',
    animation: false,
    tooltip: {
      trigger: 'axis',
      backgroundColor: cssColor('--paper', '#fff'),
      borderColor: lineColor,
      textStyle: { color: cssColor('--ink', '#212332'), fontSize: 12 },
      formatter: (raw: unknown) => {
        const params = Array.isArray(raw) ? raw : [raw]
        const first = params[0] as { dataIndex?: number } | undefined
        const bar = bars[first?.dataIndex ?? 0]
        if (!bar) return ''
        return `<b>${bar.ts.replace('T', ' ').slice(5, 16)}</b><br/>权益 ${formatAmount(bar.equity)} · 盈亏 ${toMinus(formatAmount(bar.pnl))}`
      },
    },
    grid: { left: 78, right: 16, top: 16, bottom: 26 },
    xAxis: { type: 'category', data: bars.map((b) => b.ts.slice(11, 16) || b.ts), boundaryGap: false, axisLine: { lineStyle: { color: lineColor } }, axisTick: { show: false }, axisLabel: { color: ink, fontSize: 11 } },
    yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 11, formatter: (v: number) => formatAmount(v, 0) }, splitLine: { lineStyle: { color: lineColor, type: 'dashed' as const } } },
    series: [
      {
        name: '动态权益',
        type: 'line',
        data: bars.map((b) => b.equity),
        showSymbol: false,
        lineStyle: { color: accent, width: 1.9 },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: cssColor('--artifact-border', '#e5dcfa') },
              { offset: 1, color: cssColor('--paper', '#fff') },
            ],
          },
        },
      },
    ],
  }
}

// ---------- 绩效表渲染 ----------

const RISK_LABELS: Record<string, string> = {
  total_return: '累计收益',
  annual_return: '年化收益',
  sharpe: '夏普比率',
  sortino: '索提诺比率',
  volatility: '年化波动率',
  calmar: '卡玛比率',
  max_drawdown: '最大回撤',
}
const TRADE_LABELS: Record<string, string> = {
  trade_count: '成交笔数',
  win_rate: '胜率',
  avg_trade_amount: '单笔均额',
  total_fee: '总手续费',
}
const EXEC_LABELS: Record<string, string> = {
  fill_rate: '委托成交率',
  avg_slippage: '平均滑点',
  note: '说明',
}
const RATIO_KEYS = new Set(['total_return', 'annual_return', 'volatility', 'win_rate', 'max_drawdown', 'fill_rate'])
const AMOUNT_KEYS = new Set(['avg_trade_amount', 'total_fee'])

function perfCell(key: string, value: number | string | null | undefined): React.ReactNode {
  if (value == null) return <span className="text-muted">—</span>
  if (typeof value === 'string') return value
  if (RATIO_KEYS.has(key)) return formatPercent(value, 2, key !== 'volatility' && key !== 'max_drawdown')
  if (AMOUNT_KEYS.has(key)) return formatAmount(value)
  if (key === 'trade_count') return String(Math.round(value))
  return value.toFixed(4)
}

function KvTable({ title, labels, data }: { title: string; labels: Record<string, string>; data: Record<string, number | string | null> | null | undefined }) {
  const entries = Object.entries(data ?? {})
  return (
    <div className="min-w-0">
      <h4 className="mb-2 text-muted">{title}</h4>
      {entries.length ? (
        <Table>
          <thead>
            <tr>
              <Th>指标</Th>
              <Th>数值</Th>
            </tr>
          </thead>
          <tbody>
            {entries.map(([key, value]) => (
              <Tr key={key}>
                <Td className="text-muted">{labels[key] ?? key}</Td>
                <Td className="font-bold">{perfCell(key, value)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty title="暂无数据" className="py-6" />
      )}
    </div>
  )
}

function MonthlyHeatmap({ rows }: { rows: PerfMonthlyReturn[] }) {
  const items = toArray(rows)
  if (!items.length) return <Empty title="暂无月度收益" className="py-6" />
  const years = Array.from(new Set(items.map((r) => r.month.slice(0, 4)))).sort()
  const byKey = new Map(items.filter((r) => r.return != null).map((r) => [r.month, r.return as number]))
  const maxAbs = Math.max(...Array.from(byKey.values()).map(Math.abs), 0.0001)
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'))
  return (
    <div className="min-w-0">
      <h4 className="mb-2 text-muted">月度收益热力</h4>
      <div className="overflow-auto">
        <table className="w-full min-w-[420px] border-separate border-spacing-[3px] tnum">
          <thead>
            <tr className="text-[0.78rem] text-muted">
              <th className="text-left font-semibold">年</th>
              {months.map((m) => (
                <th key={m} className="font-semibold">{Number(m)}月</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {years.map((year) => (
              <tr key={year}>
                <td className="pr-1 text-left text-[0.83rem] font-bold">{year}</td>
                {months.map((m) => {
                  const key = `${year}-${m}`
                  const value = byKey.get(key)
                  if (value == null) {
                    return (
                      <td key={m} className="rounded-[6px] bg-soft py-1.5 text-center text-[0.78rem] text-muted">
                        —
                      </td>
                    )
                  }
                  const alpha = 0.14 + (0.7 * Math.abs(value)) / maxAbs
                  const bg = value >= 0 ? `rgba(164,55,76,${alpha.toFixed(3)})` : `rgba(36,112,84,${alpha.toFixed(3)})`
                  return (
                    <td
                      key={m}
                      className="rounded-[6px] py-1.5 text-center text-[0.78rem] font-bold text-white"
                      style={{ background: bg }}
                      title={`${key}：${formatPercent(value, 2, true)}`}
                    >
                      {(value * 100).toFixed(1)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ---------- 编辑 / 删除 dialog ----------

function EditDialog({
  open,
  onOpenChange,
  detail,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  detail: SimAccountDetail
  onSaved: () => void
}) {
  const [name, setName] = React.useState(detail.name)
  const [versionId, setVersionId] = React.useState<string | null>(detail.version_id)
  const [versions, setVersions] = React.useState<StrategyVersionRef[] | null>(null)
  const [submitting, setSubmitting] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    setName(detail.name)
    setVersionId(detail.version_id)
    setVersions(null)
    api
      .get<{ items: VersionedStrategy[] | null }>('/strategy/versioned-page', { offset: 0, limit: 50 })
      .then((data) => {
        const strategy = toArray(data?.items).find((s) => s.id === detail.strategy_id)
        setVersions(Array.isArray(strategy?.versions) ? strategy!.versions! : [])
      })
      .catch(() => setVersions([]))
  }, [open, detail])

  const editable = detail.trading_status === 'stopped'

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitting(true)
    try {
      await api.patch(`/simulation-accounts/${detail.id}`, {
        name: name.trim() || detail.name,
        ...(editable && versionId && versionId !== detail.version_id ? { version_id: versionId } : {}),
      })
      toast.success('已保存仿真设置')
      onOpenChange(false)
      onSaved()
    } catch (err) {
      toast.error((err as Error)?.message ?? '保存失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="编辑仿真盘">
        <form className="grid gap-3.5" onSubmit={(e) => void submit(e)}>
          <label className="grid gap-1.5 text-[0.9rem] font-semibold">
            账户名称
            <Input maxLength={40} value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label className="grid gap-1.5 text-[0.9rem] font-semibold">
            绑定版本
            <SelectRoot value={versionId ?? undefined} onValueChange={setVersionId} disabled={!editable}>
              <SelectTrigger>
                <SelectValue placeholder={versions == null ? '加载版本中…' : '选择版本'} />
              </SelectTrigger>
              <SelectContent>
                {(versions ?? []).map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    v{v.version_number} · {v.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </SelectRoot>
          </label>
          <p className="text-[0.85rem] text-muted">
            {editable ? '更换绑定版本后需重新启动；已有持仓保留。' : '账户运行中，仅可修改名称（停止后可切换版本）。'}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => onOpenChange(false)}>取消</Button>
            <Button type="submit" variant="primary" disabled={submitting}>{submitting ? '保存中…' : '保存'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({
  open,
  onOpenChange,
  detail,
  onDeleted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  detail: SimAccountDetail
  onDeleted: () => void
}) {
  const [confirmName, setConfirmName] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  React.useEffect(() => {
    if (open) setConfirmName('')
  }, [open])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (confirmName.trim() !== detail.name) {
      toast.error('输入的账户名称不匹配')
      return
    }
    setSubmitting(true)
    try {
      await api.del(`/simulation-accounts/${detail.id}`, { confirm_name: confirmName.trim() })
      toast.success('已删除仿真盘')
      onDeleted()
    } catch (err) {
      toast.error((err as Error)?.message ?? '删除失败')
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="删除仿真盘">
        <form className="grid gap-3.5" onSubmit={(e) => void submit(e)}>
          <p className="leading-relaxed">
            将删除账户 <b>{detail.name}</b> 及其全部交易数据，操作不可撤销。请输入账户名称确认：
          </p>
          <Input value={confirmName} placeholder={detail.name} onChange={(e) => setConfirmName(e.target.value)} autoFocus />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => onOpenChange(false)}>取消</Button>
            <Button type="submit" variant="danger" disabled={submitting || confirmName.trim() !== detail.name}>
              {submitting ? '删除中…' : '确认删除'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---------- 主页面 ----------

const DATA_TABS = ['持仓', '委托', '成交', '日志', '策略源码'] as const
type DataTab = (typeof DATA_TABS)[number]
const SECTION_TABS = ['交易数据', '绩效分析'] as const
const PERF_RANGES: [string, 'today' | 'month' | 'year' | 'all'][] = [
  ['今日', 'today'],
  ['本月', 'month'],
  ['今年', 'year'],
  ['成立以来', 'all'],
]
const LOG_LEVELS = ['all', 'info', 'warn', 'error'] as const

export default function SimulationDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const theme = useAppStore((s) => s.theme)

  const [detail, setDetail] = React.useState<SimAccountDetail | null>(null)
  const [detailError, setDetailError] = React.useState<unknown>(null)
  const [detailLoading, setDetailLoading] = React.useState(true)
  const [actionBusy, setActionBusy] = React.useState(false)

  const [funds, setFunds] = React.useState<(StockFunds & Partial<FuturesFunds>) | null>(null)
  const [curves, setCurves] = React.useState<SimCurveBar[]>([])
  const [positions, setPositions] = React.useState<SimPosition[]>([])
  const [orders, setOrders] = React.useState<SimOrder[]>([])
  const [trades, setTrades] = React.useState<SimTrade[]>([])
  const [logs, setLogs] = React.useState<SimLogItem[]>([])
  const [logLevel, setLogLevel] = React.useState<(typeof LOG_LEVELS)[number]>('all')
  const [source, setSource] = React.useState<string | null>(null)
  const [tradeError, setTradeError] = React.useState<unknown>(null)

  const [section, setSection] = React.useState<(typeof SECTION_TABS)[number]>('交易数据')
  const [dataTab, setDataTab] = React.useState<DataTab>('持仓')
  const [perfRange, setPerfRange] = React.useState<'today' | 'month' | 'year' | 'all'>('month')
  const [perf, setPerf] = React.useState<PerformanceResponse | null>(null)
  const [perfLoading, setPerfLoading] = React.useState(false)
  const [perfError, setPerfError] = React.useState<unknown>(null)

  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)

  const tradeBase = `/pandaApi/poc/trade/simulation-accounts/${id ?? ''}`

  const loadDetail = React.useCallback(async () => {
    if (!id) return
    try {
      const data = await api.get<SimAccountDetail>(`/simulation-accounts/${id}`)
      setDetail(data)
      setDetailError(null)
    } catch (err) {
      setDetailError(err)
    } finally {
      setDetailLoading(false)
    }
  }, [id])

  React.useEffect(() => {
    void loadDetail()
  }, [loadDetail])

  const loadFundsAndCurves = React.useCallback(async () => {
    if (!id) return
    try {
      const [f, c] = await Promise.all([
        api.get<StockFunds & Partial<FuturesFunds>>(`${tradeBase}/funds`),
        api.get<{ bars: SimCurveBar[] | null }>(`${tradeBase}/curves/minute`).catch(() => ({ bars: [] as SimCurveBar[] })),
      ])
      setFunds(f)
      setCurves(Array.isArray(c?.bars) ? c.bars : [])
    } catch {
      // 资金接口失败时保留旧值，避免整页崩
    }
  }, [id, tradeBase])

  const loadTabData = React.useCallback(
    async (tab: DataTab) => {
      if (!id) return
      setTradeError(null)
      try {
        if (tab === '持仓') {
          const data = await api.get<{ items: SimPosition[] | null }>(`${tradeBase}/positions`)
          setPositions(toArray(data?.items))
        } else if (tab === '委托') {
          const data = await api.get<{ items: SimOrder[] | null }>(`${tradeBase}/orders`, { scope: 'all', skip: 0, count: 200 })
          setOrders(toArray(data?.items))
        } else if (tab === '成交') {
          const data = await api.get<{ items: SimTrade[] | null }>(`${tradeBase}/trades`, { scope: 'all', skip: 0, count: 200 })
          setTrades(toArray(data?.items))
        } else if (tab === '日志') {
          const data = await api.get<{ items: SimLogItem[] | null }>(`${tradeBase}/logs`, {
            ...(logLevel === 'all' ? {} : { level: logLevel }),
            count: 200,
          })
          setLogs(toArray(data?.items))
        } else {
          const data = await api.get<{ code: string | null }>(`${tradeBase}/source`)
          setSource(data?.code ?? '')
        }
      } catch (err) {
        setTradeError(err)
      }
    },
    [id, tradeBase, logLevel],
  )

  // 首次 + tab/level 变化时拉交易数据；资金与曲线始终刷新
  React.useEffect(() => {
    void loadFundsAndCurves()
    if (section === '交易数据') void loadTabData(dataTab)
  }, [loadFundsAndCurves, loadTabData, dataTab, section])

  // 绩效 tab：range 变化时拉取
  React.useEffect(() => {
    if (section !== '绩效分析' || !id) return
    let alive = true
    setPerfLoading(true)
    setPerfError(null)
    api
      .get<PerformanceResponse>(`${tradeBase}/performance`, { range: perfRange })
      .then((data) => {
        if (!alive) return
        setPerf(data)
        setPerfLoading(false)
      })
      .catch((err) => {
        if (!alive) return
        setPerfError(err)
        setPerfLoading(false)
      })
    return () => {
      alive = false
    }
  }, [section, perfRange, id, tradeBase])

  // 运行中 5s 轮询（验收：启动→15s 后资金/持仓/委托有数据）
  const status = detail?.trading_status
  React.useEffect(() => {
    if (status !== 'running' && status !== 'starting' && status !== 'stopping') return
    const timer = window.setInterval(() => {
      void loadDetail()
      void loadFundsAndCurves()
      if (section === '交易数据') void loadTabData(dataTab)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [status, loadDetail, loadFundsAndCurves, loadTabData, section, dataTab])

  const runAction = async (action: 'start' | 'stop' | 'restart') => {
    if (!id || actionBusy) return
    setActionBusy(true)
    try {
      await api.post(`/simulation-accounts/${id}/${action}`)
      toast(action === 'start' ? '仿真盘启动中' : action === 'stop' ? '仿真盘停止中' : '仿真盘重启中')
      await loadDetail()
      void loadFundsAndCurves()
    } catch (err) {
      toast.error((err as Error)?.message ?? '操作失败')
    } finally {
      setActionBusy(false)
    }
  }

  const exportDaily = async () => {
    if (!id || !detail) return
    try {
      await downloadFile(`${tradeBase}/daily-report.xlsx`, `${detail.name}-仿真日报.xlsx`)
      toast.success('日报已导出')
    } catch (err) {
      toast.error((err as Error)?.message ?? '导出失败')
    }
  }

  const curveOption = React.useMemo(
    () => buildEquityCurveOption(curves),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [curves, theme],
  )
  const drawdown = React.useMemo(() => drawdownSeries(perf), [perf])
  const perfOption = React.useMemo(
    () => buildPerfOption({ equity: toArray(perf?.equity_curve), drawdown, theme }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [perf, drawdown, theme],
  )

  if (detailLoading) {
    return (
      <div className="grid gap-3.5 p-4">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (detailError || !detail) {
    return (
      <div className="p-4">
        <Empty title="仿真盘加载失败" description={(detailError as Error)?.message ?? String(detailError ?? '账户不存在')} className="py-16">
          <div className="flex gap-2">
            <Button onClick={() => void loadDetail()}>重试</Button>
            <Button variant="ghost" onClick={() => navigate('/simulation')}>返回列表</Button>
          </div>
        </Empty>
      </div>
    )
  }

  const isFutures = detail.market === 'futures'
  const busy = status === 'starting' || status === 'stopping'
  const running = status === 'running'

  const fundItems: [string, React.ReactNode][] = isFutures
    ? [
        ['可用资金', formatAmount(funds?.availableFunds)],
        ['保证金', formatAmount(funds?.margin)],
        ['保证金率', funds?.marginRatio != null ? formatPercent(funds.marginRatio) : '—'],
        ['合约杠杆', funds?.contractLeverage != null ? `${funds.contractLeverage}×` : '—'],
        ['多头市值', formatAmount(funds?.longMarketValue)],
        ['空头市值', formatAmount(funds?.shortMarketValue)],
        ['净敞口比', funds?.netExposureRatio != null ? formatPercent(funds.netExposureRatio) : '—'],
        ['持仓盈亏', <span key="pnl" className={upDownClass(funds?.holdingPnl)}>{formatAmount(funds?.holdingPnl)}</span>],
      ]
    : [
        ['动态权益', formatAmount(curves.length ? curves[curves.length - 1].equity : detail.init_cash)],
        ['可用资金', formatAmount(funds?.availableFunds)],
        ['冻结资金', formatAmount(funds?.frozenCapital)],
        ['持仓市值', formatAmount(funds?.marketValue)],
        ['总盈亏', <span key="pnl" className={upDownClass(funds?.totalProfit)}>{formatAmount(funds?.totalProfit)}</span>],
        ['总手续费', formatAmount(funds?.totalCommission)],
        ['单位净值', funds?.netValue != null ? funds.netValue.toFixed(4) : '—'],
        ['T+1 可卖市值', formatAmount(funds?.t1SellableMarketValue)],
      ]

  const qtyName = isFutures ? '手数' : '股数'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 pb-2">
        <div className="min-w-0">
          <button
            type="button"
            className="mb-1 inline-flex cursor-pointer items-center gap-1 text-[0.85rem] text-muted hover:text-accent"
            onClick={() => navigate('/simulation')}
          >
            <Icon name="right" size={13} className="rotate-180" />
            仿真盘
          </button>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-[clamp(1.15rem,2vw,1.55rem)]">{detail.name}</h2>
            <SimStatusBadge status={status} />
          </div>
          <p className="mt-0.5 text-[0.89rem] text-muted tnum">
            {MARKET_LABEL[detail.market] ?? detail.market} · {detail.strategy_name} · v{detail.version_number} · 虚拟资金{' '}
            {formatAmount(detail.init_cash, 0)}
            {detail.sim_clock ? ` · 模拟时钟 ${detail.sim_clock.replace('T', ' ').slice(5, 16)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <>
              <Button onClick={() => void runAction('restart')} disabled={actionBusy}>重启</Button>
              <Button variant="danger" onClick={() => void runAction('stop')} disabled={actionBusy}>
                <Icon name="stop" size={14} />
                停止
              </Button>
            </>
          ) : busy ? (
            <Button variant="primary" disabled>{tradingStatusInfo(status).label}…</Button>
          ) : (
            <Button variant="primary" onClick={() => void runAction('start')} disabled={actionBusy}>
              <Icon name="play" size={14} />
              启动
            </Button>
          )}
          <Button onClick={() => setEditOpen(true)} disabled={busy}>编辑</Button>
          <Button variant="danger" onClick={() => setDeleteOpen(true)} disabled={busy}>删除</Button>
        </div>
      </header>

      {detail.error_message ? (
        <div className="mx-4 mb-2 rounded-lg border border-line bg-[var(--bad-bg)] px-3.5 py-2.5 text-[0.88rem] text-negative">
          {detail.error_message}
        </div>
      ) : null}

      <div className="grid min-h-0 flex-1 content-start gap-3.5 overflow-auto px-4 pb-4">
        {/* 资金摘要 */}
        <Card>
          <MetricGrid items={fundItems} className="mt-0" />
        </Card>

        {/* 分钟权益 */}
        <Card>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <h3>分钟权益</h3>
            <Button variant="ghost" size="sm" onClick={() => void exportDaily()}>
              <Icon name="download" size={14} />
              导出日报
            </Button>
          </div>
          {curves.length ? (
            <div className="h-[190px]">
              <EChart option={curveOption} />
            </div>
          ) : (
            <Empty title="暂无分钟权益数据" description="启动仿真盘后，策略开始逐 bar 撮合，权益曲线会出现在这里。" className="py-8" />
          )}
        </Card>

        {/* 数据区 */}
        <Card className="grid content-start gap-3">
          <Tabs value={section} onValueChange={(v) => setSection(v as (typeof SECTION_TABS)[number])}>
            <TabsList>
              {SECTION_TABS.map((s) => (
                <TabsTrigger key={s} value={s}>{s}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          {section === '交易数据' ? (
            <>
              <Tabs value={dataTab} onValueChange={(v) => setDataTab(v as DataTab)}>
                <TabsList>
                  {DATA_TABS.map((t) => (
                    <TabsTrigger key={t} value={t}>{t}</TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>

              {dataTab === '日志' ? (
                <div className="flex flex-wrap gap-1.5">
                  {LOG_LEVELS.map((lv) => (
                    <button
                      key={lv}
                      type="button"
                      aria-pressed={logLevel === lv}
                      className={cn(
                        'cursor-pointer rounded-[7px] border px-2 py-1 text-[0.8rem] font-semibold',
                        logLevel === lv ? 'border-accent text-accent' : 'border-line text-muted hover:bg-soft',
                      )}
                      onClick={() => setLogLevel(lv)}
                    >
                      {lv === 'all' ? '全部' : lv}
                    </button>
                  ))}
                </div>
              ) : null}

              {tradeError ? (
                <Empty title="交易数据加载失败" description={(tradeError as Error)?.message} className="py-8">
                  <Button variant="link" onClick={() => void loadTabData(dataTab)}>重试</Button>
                </Empty>
              ) : dataTab === '持仓' ? (
                positions.length ? (
                  <DataTable
                    headers={[isFutures ? '方向' : '可卖', '标的', `总${qtyName}`, '今仓', '昨仓', '成本价', '现价', '市值', '浮动盈亏']}
                    rows={positions.map((p) => [
                      isFutures ? (p.direction ?? '—') : fmtBig(p.sellable),
                      <span key="s" className="font-bold">{p.symbol}</span>,
                      fmtBig(p.volume),
                      fmtBig(p.tdPosition),
                      fmtBig(p.ydPosition),
                      formatPrice(p.costPrice),
                      formatPrice(p.lastPrice),
                      formatAmount(p.marketValue),
                      <span key="pnl" className={upDownClass(p.floatPnl)}>{formatAmount(p.floatPnl)}</span>,
                    ])}
                  />
                ) : (
                  <Empty title="暂无持仓" description="策略产生成交后，持仓会显示在这里。" className="py-8" />
                )
              ) : dataTab === '委托' ? (
                orders.length ? (
                  <DataTable
                    headers={['时间', '标的', '方向', '开平', '价格', `${qtyName}`, '状态', '原因']}
                    rows={orders.map((o) => [
                      formatDateTime(o.ts, true),
                      <span key="s" className="font-bold">{o.symbol}</span>,
                      <Badge key="side" tone={o.side === 'buy' ? 'bad' : 'good'}>{o.side === 'buy' ? '买入' : '卖出'}</Badge>,
                      o.offset === 'open' ? '开仓' : o.offset === 'close' ? '平仓' : (o.offset ?? '—'),
                      formatPrice(o.price),
                      fmtBig(o.qty),
                      <Badge key="st" tone={o.status === 'filled' ? 'good' : o.status === 'rejected' ? 'bad' : 'warn'}>
                        {o.status === 'filled' ? '已成交' : o.status === 'rejected' ? '已拒绝' : o.status === 'pending' ? '待成交' : o.status}
                      </Badge>,
                      <span key="r" className="text-muted">{o.reason ?? '—'}</span>,
                    ])}
                  />
                ) : (
                  <Empty title="暂无委托" className="py-8" />
                )
              ) : dataTab === '成交' ? (
                trades.length ? (
                  <DataTable
                    headers={['时间', '标的', '方向', '成交价', `${qtyName}`, '金额', '手续费', '原因']}
                    rows={trades.map((t) => [
                      formatDateTime(t.ts, true),
                      <span key="s" className="font-bold">{t.symbol}</span>,
                      <Badge key="side" tone={t.side === 'buy' ? 'bad' : 'good'}>{t.side === 'buy' ? '买入' : '卖出'}</Badge>,
                      formatPrice(t.price),
                      fmtBig(t.qty),
                      formatAmount(t.amount ?? (t.price ?? 0) * (t.qty ?? 0)),
                      formatAmount(t.fee),
                      <span key="r" className="text-muted">{t.reason ?? '—'}</span>,
                    ])}
                  />
                ) : (
                  <Empty title="暂无成交" className="py-8" />
                )
              ) : dataTab === '日志' ? (
                logs.length ? (
                  <DataTable
                    headers={['时间', '级别', '记录']}
                    rows={logs.map((l) => [
                      formatDateTime(l.ts, true),
                      <Badge key="lv" tone={l.level === 'error' ? 'bad' : l.level === 'warn' ? 'warn' : 'default'}>{l.level}</Badge>,
                      l.message,
                    ])}
                  />
                ) : (
                  <Empty title="暂无日志" className="py-8" />
                )
              ) : source != null ? (
                <div className="grid gap-2">
                  <div className="text-[0.85rem] text-muted">绑定版本 · {detail.strategy_name} v{detail.version_number}（冻结源码）</div>
                  <pre className="max-h-[520px] mb-0 overflow-auto">
                    <code>{source || '（空源码）'}</code>
                  </pre>
                </div>
              ) : (
                <div className="grid gap-2.5 p-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-2/3" />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Tabs value={perfRange} onValueChange={(v) => setPerfRange(v as typeof perfRange)}>
                  <TabsList>
                    {PERF_RANGES.map(([label, value]) => (
                      <TabsTrigger key={value} value={value}>{label}</TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <span className="text-[0.8rem] text-muted">风险调整指标为成立以来口径</span>
              </div>

              {perfLoading ? (
                <div className="grid gap-2.5 p-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-48 w-full" />
                  <Skeleton className="h-32 w-full" />
                </div>
              ) : perfError ? (
                <Empty title="绩效加载失败" description={(perfError as Error)?.message} className="py-10">
                  <Button variant="link" onClick={() => setPerfRange((r) => r)}>重试</Button>
                </Empty>
              ) : perf?.insufficient_reason ? (
                <Empty title="暂无绩效数据" description={perf.insufficient_reason} className="py-10" />
              ) : (
                <div className="grid gap-5">
                  {/* 净值 + 回撤双图 */}
                  <div>
                    <h4 className="mb-2 text-muted">净值与回撤</h4>
                    {toArray(perf?.equity_curve).length ? (
                      <div className="h-[440px]">
                        <EChart option={perfOption} />
                      </div>
                    ) : (
                      <Empty title="暂无净值数据" description="启动仿真盘产生交易后可查看。" className="py-8" />
                    )}
                  </div>

                  <div className="grid gap-5 xl:grid-cols-3">
                    <KvTable title="风险调整" labels={RISK_LABELS} data={perf?.risk_adjusted} />
                    <KvTable title="交易质量" labels={TRADE_LABELS} data={perf?.trade_quality} />
                    <KvTable title="执行质量" labels={EXEC_LABELS} data={perf?.execution_quality} />
                  </div>

                  <MonthlyHeatmap rows={toArray(perf?.monthly_returns)} />

                  <div className="grid gap-5 xl:grid-cols-2">
                    <div className="min-w-0">
                      <h4 className="mb-2 text-muted">标的归因</h4>
                      {toArray(perf?.symbol_attribution).length ? (
                        <DataTable
                          headers={['标的', '贡献', '手续费']}
                          rows={toArray(perf?.symbol_attribution).map((a) => [
                            <span key="s" className="font-bold">{a.symbol}</span>,
                            <span key="c" className={upDownClass(a.contribution)}>{formatAmount(a.contribution)}</span>,
                            formatAmount(a.fee),
                          ])}
                        />
                      ) : (
                        <Empty title="暂无归因数据" className="py-6" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <h4 className="mb-2 text-muted">每日绩效</h4>
                      {toArray(perf?.daily_performance).length ? (
                        <div className="max-h-[320px] overflow-auto">
                          <DataTable
                            headers={['日期', '期初权益', '期末权益', '日收益']}
                            rows={toArray(perf?.daily_performance).map((d: PerfDailyRow) => [
                              d.date,
                              formatAmount(d.open_equity),
                              formatAmount(d.close_equity),
                              <span key="r" className={upDownClass(d.return)}>{formatPercent(d.return, 3, true)}</span>,
                            ])}
                          />
                        </div>
                      ) : (
                        <Empty title="暂无每日绩效" className="py-6" />
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      <EditDialog open={editOpen} onOpenChange={setEditOpen} detail={detail} onSaved={() => void loadDetail()} />
      <DeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        detail={detail}
        onDeleted={() => {
          toast.success('已删除仿真盘')
          navigate('/simulation')
        }}
      />
    </div>
  )
}
