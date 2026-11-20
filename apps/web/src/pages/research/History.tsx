/*
 * 运行历史 —— prototype/sol-6.2/research.js history()。
 * 左：资产列表（策略/因子 tab + 市场筛选 + 搜索，选中态）
 * 右：运行记录（排序 total_return|sharpe|max_drawdown|trade_count|created_at，
 *     缺失指标显示「不可得」，点击跳详情）。
 */
import * as React from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DataTable } from '@/components/ui/table'
import { Input, Select } from '@/components/ui/input'
import type { Page, RunHistoryAsset, RunSnapshot } from '@/types/api'
import { PageHead, RunStatusBadge, ymdDot, useApi } from './shared'

type Kind = 'strategy' | 'factor'

export default function HistoryPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [kind, setKind] = React.useState<Kind>('strategy')
  const [market, setMarket] = React.useState('')
  const [queryInput, setQueryInput] = React.useState('')
  const [query, setQuery] = React.useState('')
  const [selectedId, setSelectedId] = React.useState<string | null>(searchParams.get('strategy') ?? searchParams.get('factor'))
  const [sortBy, setSortBy] = React.useState('created_at')

  const assets = useApi(
    () =>
      api.get<Page<RunHistoryAsset>>(
        `/run-history/${kind === 'factor' ? 'factors' : 'strategies'}/page`,
        { market, q: query, limit: 50 },
      ),
    [kind, market, query],
  )

  const items = assets.data?.items ?? []
  const selected = items.find((item) => item.id === selectedId) ?? items[0] ?? null

  const runs = useApi(
    () =>
      selected
        ? api.get<Page<RunSnapshot>>(
            `/run-history/${kind === 'factor' ? 'factor-runs' : 'strategy-runs'}/page`,
            { [kind === 'factor' ? 'factor_id' : 'strategy_id']: selected.id, sort_by: sortBy, sort_order: 'desc', limit: 50 },
          )
        : Promise.resolve({ items: [], total: 0, has_more: false, next_offset: null } as Page<RunSnapshot>),
    [selected?.id, kind, sortBy],
  )

  const runItems = runs.data?.items ?? []

  const metricCell = (value: number | null | undefined, format: (v: number) => string) =>
    value == null ? (
      <span className="text-muted">不可得</span>
    ) : (
      <span className="tnum">{format(value)}</span>
    )

  return (
    <div className="grid gap-4">
      <PageHead title="运行历史" description="按研究资产回看每次运行，比较不同参数的结果。" />

      <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(175px,222px)_minmax(0,1fr)]">
        {/* 左：资产列表 */}
        <Card className="grid min-w-0 gap-3">
          <div className="inline-flex flex-wrap gap-[5px]">
            {(
              [
                ['strategy', '策略'],
                ['factor', '因子'],
              ] as Array<[Kind, string]>
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={kind === value}
                onClick={() => {
                  setKind(value)
                  setSelectedId(null)
                }}
                className={`cursor-pointer rounded-[7px] px-[11px] py-1.5 font-semibold ${kind === value ? 'bg-tint text-accent-strong' : 'text-muted hover:bg-soft'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <Select value={market} onChange={(e) => setMarket(e.target.value)} aria-label="筛选市场">
            <option value="">全部市场</option>
            <option value="stock">A 股</option>
            <option value="futures">期货</option>
          </Select>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              setQuery(queryInput.trim())
            }}
          >
            <Input
              type="search"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="搜索研究资产"
              aria-label="搜索运行资产"
            />
            <Button type="submit">查找</Button>
          </form>

          {assets.loading ? (
            <p className="text-sm text-muted">加载资产…</p>
          ) : assets.error ? (
            <p className="text-sm text-negative">{(assets.error as Error).message}</p>
          ) : items.length ? (
            <div className="grid gap-[5px]">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`cursor-pointer rounded-[9px] px-2 py-2 text-left ${item.id === selected?.id ? 'bg-tint' : 'hover:bg-soft'}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  <strong className="block truncate text-[0.92rem]">{item.name}</strong>
                  <span className="block text-[0.78rem] text-muted">
                    {item.market === 'futures' ? '期货' : 'A 股'} · 更新 {formatDateTime(item.updated_at).slice(0, 10)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">没有匹配的研究资产。</p>
          )}
        </Card>

        {/* 右：运行记录 */}
        <Card className="grid min-w-0 gap-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div>
              <h2 className="text-[1.19rem] tracking-[-0.017em]">{selected?.name ?? '选择研究资产'}</h2>
              <p className="text-[0.85rem] text-muted">{runItems.length} 条运行记录</p>
            </div>
            {selected ? (
              <div className="flex items-end gap-2">
                <Select className="w-auto" value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="运行记录排序">
                  <option value="created_at">最近运行</option>
                  <option value="total_return">累计收益</option>
                  <option value="sharpe">夏普比率</option>
                  <option value="max_drawdown">回撤最低</option>
                  <option value="trade_count">交易笔数</option>
                </Select>
                <Button size="sm" onClick={() => runs.reload()}>
                  排序
                </Button>
              </div>
            ) : null}
          </div>

          {runs.loading ? (
            <p className="py-6 text-center text-sm text-muted">加载运行记录…</p>
          ) : runs.error ? (
            <div className="grid place-items-center gap-2 py-8 text-center">
              <strong>运行记录加载失败</strong>
              <p className="text-sm text-muted">{(runs.error as Error).message}</p>
              <Button size="sm" onClick={runs.reload}>
                重试
              </Button>
            </div>
          ) : runItems.length ? (
            <DataTable
              headers={
                kind === 'factor'
                  ? ['运行', '分析区间', '调仓周期', '分组数', '状态', '操作']
                  : ['运行', '回测区间', '累计收益', '夏普比率', '最大回撤', '交易笔数', '状态', '操作']
              }
              rows={runItems.map((run) => {
                const params = kind === 'factor' ? run.params?.analysis : run.params?.backtest
                const open = () =>
                  navigate(
                    `${kind === 'factor' ? '/factors' : '/strategies'}/${run[kind === 'factor' ? 'factor_id' : 'strategy_id']}?run=${run.id}`,
                  )
                const base = [
                  <button type="button" className="cursor-pointer text-left font-semibold text-accent hover:underline" onClick={open}>
                    {formatDateTime(run.created_at)}
                    <small className="block font-normal text-muted tnum">{run.id}</small>
                  </button>,
                  <span className="tnum whitespace-nowrap">
                    {ymdDot(String(params?.period_start ?? ''))} ~ {ymdDot(String(params?.period_end ?? ''))}
                  </span>,
                ]
                if (kind === 'factor') {
                  return [
                    ...base,
                    <span className="tnum">{params?.adjustment_cycle != null ? `${params.adjustment_cycle} 天` : '不可得'}</span>,
                    <span className="tnum">{params?.group_number != null ? `${params.group_number} 组` : '不可得'}</span>,
                    <RunStatusBadge status={run.status} />,
                    <Button size="sm" onClick={open}>
                      报告
                    </Button>,
                  ]
                }
                return [
                  ...base,
                  metricCell(run.metrics?.total_return, (v) => `${(v * 100).toFixed(1)}%`),
                  metricCell(run.metrics?.sharpe, (v) => v.toFixed(2)),
                  metricCell(run.metrics?.max_drawdown, (v) => `${(v * 100).toFixed(1)}%`),
                  metricCell(run.metrics?.trade_count, (v) => String(v)),
                  <RunStatusBadge status={run.status} />,
                  <Button size="sm" onClick={open}>
                    报告
                  </Button>,
                ]
              })}
            />
          ) : (
            <div className="grid place-items-center gap-2 py-10 text-center">
              <strong>暂无运行</strong>
              <p className="text-sm text-muted">
                {selected ? '从编辑页面发起一次运行，结果完成后可回到这里比较。' : '更换筛选条件后再查看运行记录。'}
              </p>
              {selected ? (
                <Button size="sm" onClick={() => navigate(`${kind === 'factor' ? '/factors' : '/strategies'}/${selected.id}`)}>
                  打开编辑页
                </Button>
              ) : null}
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
