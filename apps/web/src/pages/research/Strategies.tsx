/*
 * 策略库 —— prototype/sol-6.2/research.js library('backtest')。
 * page-head（按市场新建按钮组）+ 筛选（市场 tab/搜索/排序）+ 共 N 个 + 卡片网格。
 */
import * as React from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from '@/components/ui/dropdown'
import { Icon } from '@/lib/icons'
import { Input, Select } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'
import type { Page, StrategyCard } from '@/types/api'
import { ConfirmNameDialog, Field, MarketBadge, PageHead, PageResult, Sparkline, useApi } from './shared'

const NEW_PRESETS = [
  { label: 'A 股策略', market: 'stock', reference: 'stock' },
  { label: 'ETF 策略', market: 'stock', reference: 'etf' },
  { label: '期货策略', market: 'futures', reference: 'futures' },
]

export default function StrategiesPage() {
  const navigate = useNavigate()
  const [market, setMarket] = React.useState('')
  const [queryInput, setQueryInput] = React.useState('')
  const [query, setQuery] = React.useState('')
  const [sort, setSort] = React.useState('updated_at')

  const state = useApi(
    () =>
      api.get<Page<StrategyCard>>('/strategy/page', {
        market,
        q: query,
        sort_by: sort,
        sort_order: sort === 'name' ? 'asc' : 'desc',
        limit: 60,
      }),
    [market, query, sort],
  )

  const [createPreset, setCreatePreset] = React.useState<(typeof NEW_PRESETS)[number] | null>(null)
  const [newName, setNewName] = React.useState('')
  const [newDesc, setNewDesc] = React.useState('')
  const [creating, setCreating] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<StrategyCard | null>(null)

  const items = state.data?.items ?? []

  return (
    <div className="grid gap-4">
      <PageHead
        title="策略库"
        description="编辑策略、回看运行结果并保存可复用版本。"
        actions={NEW_PRESETS.map((preset) => (
          <Button key={preset.label} variant="primary" onClick={() => setCreatePreset(preset)}>
            <Icon name="plus" size={14} /> 新建{preset.label}
          </Button>
        ))}
      />

      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap gap-[5px]" role="group" aria-label="市场筛选">
            {[
              ['', '全部'],
              ['stock', 'A 股'],
              ['futures', '期货'],
            ].map(([value, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={market === value}
                onClick={() => setMarket(value)}
                className={`cursor-pointer rounded-[7px] px-[11px] py-1.5 font-semibold ${market === value ? 'bg-tint text-accent-strong' : 'text-muted hover:bg-soft'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              setQuery(queryInput.trim())
            }}
          >
            <Input
              type="search"
              className="min-w-[140px]"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="搜索名称或说明"
              aria-label="搜索策略"
            />
            <Select className="w-auto" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="排序">
              <option value="updated_at">最近更新</option>
              <option value="name">名称</option>
            </Select>
            <Button type="submit">筛选</Button>
            {query ? (
              <Button
                type="button"
                onClick={() => {
                  setQuery('')
                  setQueryInput('')
                }}
              >
                清除
              </Button>
            ) : null}
          </form>
        </div>

        <p className="my-3.5 text-xs text-muted">共 {state.data?.total ?? items.length} 个策略</p>

        <PageResult
          state={state}
          isEmpty={!items.length}
          empty={
            <Card className="grid justify-items-center gap-2 py-12 text-center">
              <strong>未找到匹配的策略</strong>
              <p className="text-sm text-muted">调整市场或搜索条件后重试。</p>
              <Button
                size="sm"
                onClick={() => {
                  setMarket('')
                  setQuery('')
                  setQueryInput('')
                }}
              >
                清除筛选
              </Button>
            </Card>
          }
        >
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-3.5">
            {items.map((item) => (
              <StrategyAssetCard key={item.id} item={item} onOpen={() => navigate(`/strategies/${item.id}`)} onDelete={() => setDeleteTarget(item)} />
            ))}
          </div>
        </PageResult>
      </div>

      {/* 新建 */}
      {createPreset ? (
        <Dialog open onOpenChange={(next) => (next ? null : setCreatePreset(null))}>
          <DialogContent title={`新建${createPreset.label}`}>
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault()
                if (!newName.trim()) {
                  toast.error('请输入策略名称')
                  return
                }
                try {
                  setCreating(true)
                  const res = await api.post<{ id: string }>('/strategy', {
                    name: newName.trim(),
                    description: newDesc.trim(),
                    market: createPreset.market,
                    reference_market: createPreset.reference,
                  })
                  toast('草稿已创建')
                  navigate(`/strategies/${res.id}`)
                } catch (err) {
                  toast.error((err as Error).message)
                } finally {
                  setCreating(false)
                }
              }}
            >
              <Field label="名称">
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} required maxLength={40} autoFocus />
              </Field>
              <Field label="说明">
                <Input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} maxLength={120} placeholder="一句话描述策略逻辑（可选）" />
              </Field>
              <p className="text-sm text-muted">
                市场：{createPreset.label}（market={createPreset.market}，基准域={createPreset.reference}）
              </p>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setCreatePreset(null)}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={creating}>
                  创建草稿
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      <ConfirmNameDialog
        open={!!deleteTarget}
        title="删除策略"
        name={deleteTarget?.name ?? ''}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          await api.del(`/strategy/${deleteTarget.id}`, { confirm_name: deleteTarget.name })
          toast('已删除策略')
          setDeleteTarget(null)
          state.reload()
        }}
      />
    </div>
  )
}

export function StrategyAssetCard({
  item,
  onOpen,
  onDelete,
}: {
  item: StrategyCard
  onOpen: () => void
  onDelete: () => void
}) {
  const summary = item.last_run_summary
  return (
    <Card className="grid gap-0 p-[17px]">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          <MarketBadge market={item.market} reference={item.reference_market} />
        </div>
        <Dropdown>
          <DropdownTrigger asChild>
            <Button size="iconSm" variant="ghost" aria-label="资产操作">
              <Icon name="more" size={14} />
            </Button>
          </DropdownTrigger>
          <DropdownContent align="end">
            <DropdownItem onSelect={onOpen}>查看详情</DropdownItem>
            <DropdownItem className="text-negative" onSelect={onDelete}>
              删除策略…
            </DropdownItem>
          </DropdownContent>
        </Dropdown>
      </div>

      <button type="button" className="my-3 cursor-pointer px-0 py-0 text-left" onClick={onOpen}>
        <h2 className="mb-1.5 truncate text-[1rem] font-[650] group-hover:text-accent">{item.name}</h2>
        <p className="line-clamp-2 min-h-[2.9em] text-[0.92rem] leading-[1.55] text-muted break-all">{item.description || '暂无说明'}</p>
      </button>

      {summary ? (
        <div className="grid grid-cols-[minmax(64px,1fr)_minmax(106px,auto)] items-center gap-3 border-y border-line py-2">
          <Sparkline points={item.equity_thumbnail} />
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <small className="block text-[0.78rem] text-muted">累计收益</small>
              <strong className="tnum text-[0.95rem]">{summary.total_return == null ? '—' : `${(summary.total_return * 100).toFixed(1)}%`}</strong>
            </div>
            <div>
              <small className="block text-[0.78rem] text-muted">夏普比率</small>
              <strong className="tnum text-[0.95rem]">{summary.sharpe == null ? '—' : summary.sharpe.toFixed(2)}</strong>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid min-h-[70px] items-center border-y border-line py-2 text-[0.92rem] text-muted">暂无回测</div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>更新于 {formatDate(item.updated_at)}</span>
        <Button size="sm" onClick={onOpen}>
          查看策略
        </Button>
      </div>
    </Card>
  )
}
