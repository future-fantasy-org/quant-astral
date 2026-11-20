/*
 * 研究域页面共享件：市场口径、加载/轮询 hook、echarts 封装、代码编辑器、
 * 页头/分页/删除确认等。仅 task-13 写范围内的页面与报告组件使用。
 */
import * as React from 'react'
import * as echarts from 'echarts'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Icon } from '@/lib/icons'
import { Input } from '@/components/ui/input'
import { useAppStore } from '@/store/app'
import type { Page } from '@/types/api'

// ---------- 口径与文案 ----------

export const MARKET_LABEL: Record<string, string> = {
  stock: 'A 股',
  etf: 'ETF',
  futures: '期货',
}

export const FREQ_LABEL: Record<string, string> = {
  '1d': '日线',
  '1w': '周线',
  '1M': '月线',
}

export const INDEX_LABEL: Record<string, string> = {
  SH000001: '上证指数',
  SH000300: '沪深300',
  SH000905: '中证500',
  SH000852: '中证1000',
}

export const STAGE_LABEL: Record<string, string> = {
  loading_data: '加载历史行情',
  running: '模拟调仓与成交',
  calculating: '计算指标与报告',
  archiving: '归档结果',
}

export const BACKTEST_STEPS = ['加载历史行情', '模拟调仓与成交', '计算指标与报告']
export const FACTOR_STEPS = ['载入样本', '计算因子值', '分析收益与 IC']

export function marketLabel(market?: string | null): string {
  return MARKET_LABEL[market ?? ''] ?? market ?? '—'
}

export function benchmarkLabel(symbol?: string | null): string {
  if (!symbol) return '无基准'
  return INDEX_LABEL[symbol] ?? symbol
}

export function dataSourceLabel(source?: string | null): string {
  if (!source || source === 'synthetic') return '合成数据'
  if (source === 'akshare') return '真实行情'
  return source
}

/** '20240101' | '2024-01-01' → '2024.01.01'；异常原样返回 */
export function ymdDot(value?: string | null): string {
  if (!value) return '—'
  const raw = String(value).slice(0, 10).replace(/-/g, '')
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}.${raw.slice(4, 6)}.${raw.slice(6, 8)}`
  return String(value)
}

/** '2024-01-01' | '20240101' → '2024-01-01'（date input 用）；异常返回空串 */
export function ymdDash(value?: string | null): string {
  if (!value) return ''
  const raw = String(value).slice(0, 10).replace(/\./g, '-')
  const compact = raw.replace(/-/g, '')
  if (/^\d{8}$/.test(compact)) return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`
  return ''
}

/** '2024-01-01' → '20240101'（后端 period 字段用） */
export function ymdCompact(value?: string | null): string {
  const dash = ymdDash(value)
  return dash ? dash.replace(/-/g, '') : ''
}

export const TERMINAL_RUN_STATUS = new Set(['succeeded', 'failed', 'cancelled', 'deleted'])

export function isRunActive(status?: string | null): boolean {
  return !!status && !TERMINAL_RUN_STATUS.has(status)
}

// ---------- 数据 hook ----------

export interface ApiState<T> {
  data: T | null
  loading: boolean
  error: unknown
  reload: () => void
  setData: React.Dispatch<React.SetStateAction<T | null>>
}

/** 请求 + 三态；deps 变化自动重取（仅传基本类型，避免循环） */
export function useApi<T>(fetcher: () => Promise<T>, deps: unknown[]): ApiState<T> {
  const [data, setData] = React.useState<T | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<unknown>(null)
  const [tick, setTick] = React.useState(0)
  const fetchRef = React.useRef(fetcher)
  fetchRef.current = fetcher

  React.useEffect(() => {
    const controller = new AbortController()
    let alive = true
    setLoading(true)
    setError(null)
    fetchRef
      .current()
      .then((result) => {
        if (alive) setData(result)
      })
      .catch((err) => {
        if (alive && (err as Error)?.name !== 'AbortError') setError(err)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])

  const reload = React.useCallback(() => setTick((n) => n + 1), [])
  return { data, loading, error, reload, setData }
}

/** active 为 true 时每 intervalMs 触发一次 */
export function useInterval(callback: () => void, active: boolean, intervalMs = 4000) {
  const ref = React.useRef(callback)
  ref.current = callback
  React.useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => ref.current(), intervalMs)
    return () => window.clearInterval(timer)
  }, [active, intervalMs])
}

// ---------- 颜色（原型 report.js colors + tokens.css 语义变量） ----------

/** prototype/sol-6.2 report.js colors（多系列调色板） */
export const PALETTE = ['#7356d9', '#7b879b', '#2b927e', '#cd8251', '#4592cc', '#b26eab']
/** 原型蜡烛/交易标记色 */
export const CANDLE_UP = '#be5c66'
export const CANDLE_DOWN = '#359184'
export const MARK_BUY = '#b8495b'
export const MARK_SELL = '#1c806f'

export function cssVar(name: string, fallback = ''): string {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

// ---------- echarts 封装 ----------

export function Chart({
  option,
  height = 280,
  className,
  ariaLabel,
}: {
  option: echarts.EChartsOption
  height?: number | string
  className?: string
  ariaLabel?: string
}) {
  const holder = React.useRef<HTMLDivElement | null>(null)
  const chart = React.useRef<echarts.ECharts | null>(null)

  React.useEffect(() => {
    if (!holder.current) return
    const instance = echarts.init(holder.current)
    chart.current = instance
    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(holder.current)
    return () => {
      observer.disconnect()
      instance.dispose()
      chart.current = null
    }
  }, [])

  React.useEffect(() => {
    chart.current?.setOption(option, { notMerge: true })
  }, [option])

  return (
    <div
      ref={holder}
      role="img"
      aria-label={ariaLabel ?? '图表'}
      className={cn('w-full', className)}
      style={{ height: typeof height === 'number' ? `${height}px` : height }}
    />
  )
}

/** 卡片 sparkline（原型 .ra-spark） */
export function Sparkline({
  points,
  height = 44,
}: {
  points?: Array<{ ts: string; equity: number }> | null
  height?: number
}) {
  const option = React.useMemo<echarts.EChartsOption>(() => {
    const list = Array.isArray(points) ? points : []
    return {
      grid: { left: 0, right: 0, top: 2, bottom: 2 },
      xAxis: { type: 'category', show: false, data: list.map((p) => p.ts) },
      yAxis: { type: 'value', show: false },
      tooltip: { show: false },
      series: [
        {
          type: 'line',
          data: list.map((p) => p.equity),
          showSymbol: false,
          smooth: true,
          lineStyle: { width: 1.6, color: cssVar('--accent', '#6348ca') },
          areaStyle: { opacity: 0.08, color: cssVar('--accent', '#6348ca') },
        },
      ],
    }
  }, [points])
  if (!points || points.length < 2) return null
  return <Chart option={option} height={height} ariaLabel="净值缩略图" />
}

// ---------- 结构组件 ----------

export function PageHead({
  title,
  description,
  actions,
}: {
  title: string
  description?: React.ReactNode
  actions?: React.ReactNode
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[1.81rem] leading-[1.23] font-[680] tracking-[-0.035em]">{title}</h1>
        {description ? <p className="mt-1 text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}

/** 每页 8 条的分页器（原型 .report-pager） */
export function Pager({
  page,
  pages,
  total,
  onPage,
}: {
  page: number
  pages: number
  total: number
  onPage: (page: number) => void
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
      <p className="text-[0.82rem] text-muted tnum">
        共 {total} 条 · 第 {page} / {pages} 页
      </p>
      <div>
        <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          上一页
        </Button>
        <Button size="sm" className="ml-1" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          下一页
        </Button>
      </div>
    </div>
  )
}

/** 搜索 + 8 条分页的列表小 hook */
export function usePagedList<T>(items: T[], pageSize = 8) {
  const [query, setQuery] = React.useState('')
  const [page, setPage] = React.useState(1)
  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((item) =>
      JSON.stringify(item).toLowerCase().includes(q),
    )
  }, [items, query])
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const current = Math.min(page, pages)
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize)
  return {
    query,
    setQuery,
    page: current,
    setPage,
    filtered,
    visible,
    pages,
    total: filtered.length,
  }
}

/** 删除二次确认（后端 confirm_name 契约） */
export function ConfirmNameDialog({
  open,
  title,
  name,
  description,
  onClose,
  onConfirm,
}: {
  open: boolean
  title: string
  name: string
  description?: React.ReactNode
  onClose: () => void
  onConfirm: () => Promise<void> | void
}) {
  const [value, setValue] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    if (open) {
      setValue('')
      setBusy(false)
    }
  }, [open])
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      {open ? (
        <DialogContent title={title}>
          <div className="grid gap-3">
            <p className="text-sm text-muted">
              {description ?? (
                <>
                  将删除「<b className="text-ink">{name}</b>」及其草稿与版本。输入名称 <b className="text-ink">{name}</b> 确认：
                </>
              )}
            </p>
            <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={name} aria-label="确认名称" />
            <div className="flex justify-end gap-2">
              <Button onClick={onClose}>取消</Button>
              <Button
                variant="danger"
                disabled={value !== name || busy}
                onClick={async () => {
                  setBusy(true)
                  try {
                    await onConfirm()
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                确认删除
              </Button>
            </div>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

/** 代码编辑器：行号 + 等宽 + 错误行高亮（原型 .ra-code） */
export const CodeEditor = React.forwardRef<
  HTMLTextAreaElement,
  {
    value: string
    onChange: (value: string) => void
    errorLines?: number[]
    ariaLabel?: string
    className?: string
    rows?: number
  }
>(function CodeEditor({ value, onChange, errorLines = [], ariaLabel, className, rows = 10 }, ref) {
  const gutter = React.useRef<HTMLDivElement | null>(null)
  const lineCount = value.split('\n').length
  const errorSet = React.useMemo(() => new Set(errorLines.filter((n) => n > 0)), [errorLines])
  return (
    <div
      className={cn(
        'flex overflow-hidden rounded-lg border border-line bg-soft focus-within:border-accent',
        className,
      )}
    >
      <div
        ref={gutter}
        aria-hidden="true"
        className="max-h-[420px] overflow-hidden py-2.5 text-right font-mono text-[0.85rem] leading-[1.55] text-muted select-none"
        style={{ minWidth: 44 }}
      >
        {Array.from({ length: lineCount }, (_, i) => (
          <div key={i} className={cn('px-2', errorSet.has(i + 1) && 'bg-[var(--bad-bg)] font-bold text-negative')}>
            {i + 1}
          </div>
        ))}
      </div>
      <textarea
        ref={ref}
        rows={rows}
        value={value}
        spellCheck={false}
        wrap="off"
        aria-label={ariaLabel ?? '代码编辑器'}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop
        }}
        className="max-h-[420px] min-h-[160px] flex-1 resize-y bg-transparent py-2.5 pr-2.5 font-mono text-[0.85rem] leading-[1.55] text-ink outline-none"
      />
    </div>
  )
})

// ---------- 业务小件 ----------

export function RunStatusBadge({ status }: { status?: string | null }) {
  const info = RUN_STATUS_UI[status ?? ''] ?? { label: status || '—', tone: 'default' as const }
  return <Badge tone={info.tone}>{info.label}</Badge>
}

const RUN_STATUS_UI: Record<string, { label: string; tone: 'warn' | 'accent' | 'good' | 'bad' | 'default' }> = {
  queued: { label: '排队中', tone: 'warn' },
  running: { label: '运行中', tone: 'accent' },
  cancelling: { label: '取消中', tone: 'warn' },
  succeeded: { label: '已完成', tone: 'good' },
  cancelled: { label: '已取消', tone: 'default' },
  failed: { label: '运行失败', tone: 'bad' },
  deleted: { label: '已删除', tone: 'default' },
}

export function MarketBadge({ market, reference }: { market?: string | null; reference?: string | null }) {
  return (
    <>
      <Badge>{marketLabel(market)}</Badge>
      {reference && reference !== market ? <Badge tone="outline">{marketLabel(reference)}</Badge> : null}
    </>
  )
}

/** AI 动作：POST → 跳关联会话（原型 research-ask 的工程版） */
export function useAiAction() {
  const setActiveConversation = useAppStore((s) => s.setActiveConversation)
  const bump = useAppStore((s) => s.bumpConversations)
  return React.useCallback(
    async (path: string, fallbackPrompt: string, navigate: (to: string) => void) => {
      try {
        const res = await api.post<{ conversation_id?: string; run_id?: string; note?: string }>(path, {})
        bump()
        if (res.conversation_id) {
          setActiveConversation(res.conversation_id)
          navigate('/')
          return
        }
        throw new Error(res.note || '未返回会话')
      } catch (err) {
        void fallbackPrompt
        throw err
      }
    },
    [bump, setActiveConversation],
  )
}

/** 表单区 label 容器（原型 .field） */
export function Field({
  label,
  children,
  className,
}: {
  label: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <label className={cn('grid gap-1.5', className)}>
      <span className="text-[0.85rem] text-muted">{label}</span>
      {children}
    </label>
  )
}

export function SectionHead({ title, note, right }: { title: React.ReactNode; note?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
      <div className="min-w-0">
        <h2 className="text-[1.19rem] tracking-[-0.017em]">{title}</h2>
        {note ? <p className="mt-0.5 text-[0.85rem] text-muted">{note}</p> : null}
      </div>
      {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
    </div>
  )
}

export function ErrorNote({ error }: { error?: unknown }) {
  if (!error) return null
  return (
    <p role="alert" className="text-[0.85rem] text-negative">
      {(error as Error)?.message ?? String(error)}
    </p>
  )
}

export function PageResult<T>({
  state,
  onRetry,
  isEmpty,
  empty,
  children,
}: {
  state: ApiState<T>
  onRetry?: () => void
  isEmpty?: boolean
  empty?: React.ReactNode
  children: React.ReactNode
}) {
  if (state.loading && !state.data) {
    return (
      <div className="grid gap-2.5 p-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-12 animate-pulse rounded-lg bg-soft" />
        ))}
      </div>
    )
  }
  if (state.error) {
    return (
      <div className="grid place-items-center gap-2 px-4 py-12 text-center">
        <Icon name="bolt" className="text-negative" />
        <h3>加载失败</h3>
        <p className="text-sm text-muted">{(state.error as Error)?.message ?? String(state.error)}</p>
        <Button size="sm" onClick={onRetry ?? state.reload}>
          重试
        </Button>
      </div>
    )
  }
  if (isEmpty) return <>{empty}</>
  return <>{children}</>
}

export type { Page }

// ---------- 历史版本面板（策略/因子同构：/strategy|factor/{id}/versions 族） ----------

import type { AssetVersion } from '@/types/api'
import { formatDateTime } from '@/lib/format'
import { toast } from '@/components/ui/toast'

export function VersionList({
  assetKind,
  assetId,
  onRestored,
}: {
  assetKind: 'strategy' | 'factor'
  assetId: string
  onRestored?: () => void
}) {
  const base = assetKind === 'factor' ? '/factor' : '/strategy'
  const state = useApi(() => api.get<{ items: AssetVersion[]; total: number }>(`${base}/${assetId}/versions`), [base, assetId])
  const [saveOpen, setSaveOpen] = React.useState(false)
  const [versionName, setVersionName] = React.useState('')
  const [renaming, setRenaming] = React.useState<AssetVersion | null>(null)
  const [renameValue, setRenameValue] = React.useState('')
  const [deleting, setDeleting] = React.useState<AssetVersion | null>(null)
  const [busy, setBusy] = React.useState(false)

  const items = state.data?.items ?? []

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted">{items.length ? `已保存 ${items.length} 个版本` : '尚无已保存版本'}</p>
        <Button size="sm" onClick={() => setSaveOpen(true)}>
          保存当前版本
        </Button>
      </div>
      {items.length ? (
        items.map((version) => (
          <article key={version.id} className="rounded-[9px] border border-line p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <strong>v{version.version_number}{version.name ? ` · ${version.name}` : ''}</strong>
              <span className="text-xs text-muted">{formatDateTime(version.created_at)}</span>
              {version.run_id ? <Badge tone="outline">关联运行 {version.run_id.slice(0, 10)}</Badge> : null}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button
                size="sm"
                disabled={busy}
                onClick={async () => {
                  try {
                    setBusy(true)
                    await api.post(`${base}/${assetId}/versions/${version.id}/restore`)
                    toast('版本已恢复为当前草稿')
                    onRestored?.()
                  } catch (err) {
                    toast.error((err as Error).message)
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                恢复到草稿
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setRenaming(version)
                  setRenameValue(version.name)
                }}
              >
                重命名
              </Button>
              <Button size="sm" variant="danger" onClick={() => setDeleting(version)}>
                删除
              </Button>
            </div>
          </article>
        ))
      ) : (
        <p className="rounded-lg bg-soft p-5 text-center text-sm text-muted">
          在「参数与代码」检查草稿后，可保存一个可恢复的版本。
        </p>
      )}

      {saveOpen ? (
        <Dialog open onOpenChange={(next) => (next ? null : setSaveOpen(false))}>
          <DialogContent title="保存研究版本">
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault()
                try {
                  setBusy(true)
                  await api.post(`${base}/${assetId}/versions`, { name: versionName.trim() || undefined })
                  toast('版本已保存')
                  setSaveOpen(false)
                  setVersionName('')
                  state.reload()
                } catch (err) {
                  toast.error((err as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <p className="text-sm text-muted">保存当前草稿的参数和代码快照，之后可在历史版本中恢复。</p>
              <Field label="版本名称（可选）">
                <Input value={versionName} onChange={(e) => setVersionName(e.target.value)} maxLength={32} autoFocus />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setSaveOpen(false)}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={busy}>
                  保存版本
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      {renaming ? (
        <Dialog open onOpenChange={(next) => (next ? null : setRenaming(null))}>
          <DialogContent title="重命名版本">
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault()
                try {
                  setBusy(true)
                  await api.patch(`${base}/${assetId}/versions/${renaming.id}`, { name: renameValue.trim() || `v${renaming.version_number}` })
                  toast('版本已重命名')
                  setRenaming(null)
                  state.reload()
                } catch (err) {
                  toast.error((err as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <Field label="版本名称">
                <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} maxLength={32} autoFocus />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setRenaming(null)}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={busy}>
                  保存名称
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      <Dialog open={!!deleting} onOpenChange={(next) => (next ? null : setDeleting(null))}>
        {deleting ? (
          <DialogContent title="删除版本">
            <p className="text-sm text-muted">
              将从历史版本中移除 v{deleting.version_number}
              {deleting.name ? ` · ${deleting.name}` : ''}。
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <Button onClick={() => setDeleting(null)}>取消</Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={async () => {
                  try {
                    setBusy(true)
                    await api.del(`${base}/${assetId}/versions/${deleting.id}`)
                    toast('已删除版本')
                    setDeleting(null)
                    state.reload()
                  } catch (err) {
                    toast.error((err as Error).message)
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                确认删除
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  )
}

/** 40901 修订冲突：自动重载最新 revision 后重试一次 */
export async function patchWithRevisionRetry<T>(
  currentRevision: number,
  request: (revision: number) => Promise<T>,
  reload: () => Promise<number | undefined>,
): Promise<T> {
  try {
    return await request(currentRevision)
  } catch (err) {
    if ((err as { code?: number }).code !== 40901) throw err
    const revision = await reload()
    if (revision == null) throw err
    toast('草稿已被并发修改，已自动重载并重试')
    return request(revision)
  }
}
