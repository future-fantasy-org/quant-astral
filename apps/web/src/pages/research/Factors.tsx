/*
 * 因子库 —— prototype/sol-6.2/research.js library('factor')。与策略库同构，
 * 展示 平均 IC / Rank IC 指标与多空收益缩略图。
 */
import * as React from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from '@/components/ui/dropdown'
import { Icon } from '@/lib/icons'
import { Input, Select } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'
import type { FactorCard, Page } from '@/types/api'
import { ConfirmNameDialog, Field, PageHead, PageResult, Sparkline, useApi } from './shared'

export default function FactorsPage() {
  const navigate = useNavigate()
  const [market, setMarket] = React.useState('')
  const [queryInput, setQueryInput] = React.useState('')
  const [query, setQuery] = React.useState('')

  const state = useApi(
    () => api.get<Page<FactorCard>>('/factor/page', { market, q: query, limit: 60 }),
    [market, query],
  )

  const [createOpen, setCreateOpen] = React.useState(false)
  const [newName, setNewName] = React.useState('')
  const [newDesc, setNewDesc] = React.useState('')
  const [newMarket, setNewMarket] = React.useState('stock')
  const [newCodeType, setNewCodeType] = React.useState('formula')
  const [creating, setCreating] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<FactorCard | null>(null)

  const items = state.data?.items ?? []

  return (
    <div className="grid gap-4">
      <PageHead
        title="因子库"
        description="管理因子表达式，比较样本分组收益与相关性。"
        actions={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={14} /> 新建因子
          </Button>
        }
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
              aria-label="搜索因子"
            />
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

        <p className="my-3.5 text-xs text-muted">共 {state.data?.total ?? items.length} 个因子</p>

        <PageResult
          state={state}
          isEmpty={!items.length}
          empty={
            <Card className="grid justify-items-center gap-2 py-12 text-center">
              <strong>未找到匹配的因子</strong>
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
              <Card key={item.id} className="grid gap-0 p-[17px]">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    <Badge>{item.market === 'futures' ? '期货' : 'A 股'}</Badge>
                    <Badge tone="outline">{item.code_type === 'python' ? 'Python' : '公式'}</Badge>
                  </div>
                  <Dropdown>
                    <DropdownTrigger asChild>
                      <Button size="iconSm" variant="ghost" aria-label="资产操作">
                        <Icon name="more" size={14} />
                      </Button>
                    </DropdownTrigger>
                    <DropdownContent align="end">
                      <DropdownItem onSelect={() => navigate(`/factors/${item.id}`)}>查看详情</DropdownItem>
                      <DropdownItem className="text-negative" onSelect={() => setDeleteTarget(item)}>
                        删除因子…
                      </DropdownItem>
                    </DropdownContent>
                  </Dropdown>
                </div>

                <button
                  type="button"
                  className="my-3 cursor-pointer px-0 py-0 text-left"
                  onClick={() => navigate(`/factors/${item.id}`)}
                >
                  <h2 className="mb-1.5 truncate text-[1rem] font-[650]">{item.name}</h2>
                  <p className="line-clamp-2 min-h-[2.9em] text-[0.92rem] leading-[1.55] text-muted break-all">{item.description || '暂无说明'}</p>
                </button>

                {item.last_analysis_summary ? (
                  <div className="grid grid-cols-[minmax(64px,1fr)_minmax(106px,auto)] items-center gap-3 border-y border-line py-2">
                    <Sparkline points={item.return_thumbnail} />
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <small className="block text-[0.78rem] text-muted">平均 IC</small>
                        <strong className="tnum text-[0.95rem]">{item.last_analysis_summary.ic_mean?.toFixed(4) ?? '—'}</strong>
                      </div>
                      <div>
                        <small className="block text-[0.78rem] text-muted">Rank IC</small>
                        <strong className="tnum text-[0.95rem]">{item.last_analysis_summary.rank_ic_mean?.toFixed(4) ?? '—'}</strong>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid min-h-[70px] items-center border-y border-line py-2 text-[0.92rem] text-muted">暂无分析</div>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                  <span>更新于 {formatDate(item.updated_at)}</span>
                  <Button size="sm" onClick={() => navigate(`/factors/${item.id}`)}>
                    查看因子
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </PageResult>
      </div>

      {createOpen ? (
        <Dialog open onOpenChange={(next) => (next ? null : setCreateOpen(false))}>
          <DialogContent title="新建因子">
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault()
                if (!newName.trim()) {
                  toast.error('请输入因子名称')
                  return
                }
                try {
                  setCreating(true)
                  const res = await api.post<{ id: string }>('/factor', {
                    name: newName.trim(),
                    description: newDesc.trim(),
                    market: newMarket,
                    code_type: newCodeType,
                    code: '',
                  })
                  toast('草稿已创建')
                  navigate(`/factors/${res.id}`)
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
              <div className="grid grid-cols-2 gap-3">
                <Field label="市场">
                  <Select value={newMarket} onChange={(e) => setNewMarket(e.target.value)}>
                    <option value="stock">A 股</option>
                    <option value="futures">期货</option>
                  </Select>
                </Field>
                <Field label="表达形式">
                  <Select value={newCodeType} onChange={(e) => setNewCodeType(e.target.value)}>
                    <option value="formula">公式</option>
                    <option value="python">Python</option>
                  </Select>
                </Field>
              </div>
              <Field label="说明">
                <Input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} maxLength={120} placeholder="一句话描述因子逻辑（可选）" />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setCreateOpen(false)}>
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
        title="删除因子"
        name={deleteTarget?.name ?? ''}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          await api.del(`/factor/${deleteTarget.id}`, { confirm_name: deleteTarget.name })
          toast('已删除因子')
          setDeleteTarget(null)
          state.reload()
        }}
      />
    </div>
  )
}
