/*
 * 仿真盘列表页（/simulation）——对齐 prototype/sol-6.2 market.js 仿真列表 +
 * 新建 dialog（选有版本策略 + 版本 + 资金 + 名称）。点击账户进入 /simulation/:id。
 */
import * as React from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { Icon } from '@/lib/icons'
import { MARKET_LABEL } from '@/pages/market/Market'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Empty, ListState } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import {
  SelectContent,
  SelectItem,
  SelectRoot,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from '@/components/ui/toast'
import type {
  SimAccountsPage,
  SimAccountSummary,
  StrategyVersionRef,
  VersionedStrategy,
} from '@/types/api'

/** trading_status → [文案, badge tone]（契约 §6：stopped|starting|running|stopping|failed|unknown） */
export function tradingStatusInfo(status: string | null | undefined): { label: string; tone: 'default' | 'good' | 'warn' | 'bad' | 'accent' } {
  switch (status) {
    case 'running':
      return { label: '运行中', tone: 'good' }
    case 'starting':
      return { label: '启动中', tone: 'warn' }
    case 'stopping':
      return { label: '停止中', tone: 'warn' }
    case 'failed':
      return { label: '失败', tone: 'bad' }
    case 'stopped':
      return { label: '已停止', tone: 'default' }
    default:
      return { label: '未知', tone: 'default' }
  }
}

export function SimStatusBadge({ status }: { status: string | null | undefined }) {
  const info = tradingStatusInfo(status)
  return <Badge tone={info.tone}>{info.label}</Badge>
}

interface CreateFormState {
  strategies: VersionedStrategy[] | null
  loading: boolean
  error: unknown
  strategyId: string | null
  versionId: string | null
  name: string
  initCash: string
  submitting: boolean
}

const EMPTY_FORM: CreateFormState = {
  strategies: null,
  loading: false,
  error: null,
  strategyId: null,
  versionId: null,
  name: '',
  initCash: '1000000',
  submitting: false,
}

export default function SimulationPage() {
  const navigate = useNavigate()
  const [list, setList] = React.useState<{ loading: boolean; error: unknown; items: SimAccountSummary[] }>({
    loading: true,
    error: null,
    items: [],
  })
  const [dialogOpen, setDialogOpen] = React.useState(false)
  const [form, setForm] = React.useState<CreateFormState>(EMPTY_FORM)

  const loadAccounts = React.useCallback(async () => {
    setList((s) => ({ ...s, loading: true, error: null }))
    try {
      const data = await api.get<SimAccountsPage>('/simulation-accounts', { offset: 0, limit: 50 })
      setList({ loading: false, error: null, items: Array.isArray(data?.items) ? data.items : [] })
    } catch (err) {
      setList((s) => ({ ...s, loading: false, error: err }))
    }
  }, [])

  React.useEffect(() => {
    void loadAccounts()
  }, [loadAccounts])

  // 打开新建 dialog 时拉取有版本策略（ETF 不可仿真，契约 §6）
  React.useEffect(() => {
    if (!dialogOpen || form.strategies != null || form.loading) return
    setForm((s) => ({ ...s, loading: true, error: null }))
    api
      .get<{ items: VersionedStrategy[] | null }>('/strategy/versioned-page', { offset: 0, limit: 50 })
      .then((data) => {
        const usable = (Array.isArray(data?.items) ? data.items : []).filter(
          (s) => s.market !== 'etf' && Array.isArray(s.versions) && s.versions.length > 0,
        )
        setForm((s) => ({
          ...s,
          loading: false,
          strategies: usable,
          strategyId: usable[0]?.id ?? null,
          versionId: (usable[0]?.versions?.[0] as StrategyVersionRef | undefined)?.id ?? null,
        }))
      })
      .catch((err) => setForm((s) => ({ ...s, loading: false, error: err })))
  }, [dialogOpen, form.strategies, form.loading])

  const currentStrategy = (form.strategies ?? []).find((s) => s.id === form.strategyId) ?? null
  const currentVersions: StrategyVersionRef[] = Array.isArray(currentStrategy?.versions) ? currentStrategy!.versions! : []

  const pickStrategy = (id: string) => {
    const strategy = (form.strategies ?? []).find((s) => s.id === id) ?? null
    setForm((s) => ({ ...s, strategyId: id, versionId: (strategy?.versions?.[0] as StrategyVersionRef | undefined)?.id ?? null }))
  }

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.strategyId || !form.versionId) {
      toast.error('请选择策略和版本')
      return
    }
    const cash = Number(form.initCash)
    if (!Number.isFinite(cash) || cash < 1000) {
      toast.error('初始资金须至少 1,000 元')
      return
    }
    setForm((s) => ({ ...s, submitting: true }))
    try {
      const data = await api.post<{ id: string }>('/simulation-accounts', {
        strategy_id: form.strategyId,
        version_id: form.versionId,
        name: form.name.trim() || undefined,
        init_cash: cash,
      })
      toast.success('已创建仿真盘')
      setDialogOpen(false)
      setForm(EMPTY_FORM)
      navigate(`/simulation/${data.id}`)
    } catch (err) {
      toast.error((err as Error)?.message ?? '创建失败')
      setForm((s) => ({ ...s, submitting: false }))
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-2">
        <div>
          <h1>仿真盘</h1>
          <p className="text-muted">在虚拟资金账户中观察策略运行</p>
        </div>
        <Button variant="primary" onClick={() => setDialogOpen(true)}>
          <Icon name="plus" size={15} />
          新建仿真盘
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
        <Card className="p-0">
          <ListState
            loading={list.loading}
            error={list.error}
            onRetry={() => void loadAccounts()}
            empty={
              list.items.length ? undefined : (
                <Empty title="还没有仿真账户" description="选择一个已保存的策略版本，用虚拟资金观察它的实盘表现。">
                  <Button variant="primary" onClick={() => setDialogOpen(true)}>新建仿真盘</Button>
                </Empty>
              )
            }
          >
            <table className="w-full tnum">
              <thead>
                <tr className="text-left text-[0.85rem] text-muted">
                  <th className="px-4 py-[9px] font-semibold">账户名称</th>
                  <th className="px-3 py-[9px] font-semibold">策略 · 版本</th>
                  <th className="px-3 py-[9px] font-semibold">市场</th>
                  <th className="px-3 py-[9px] font-semibold">状态</th>
                  <th className="px-3 py-[9px] font-semibold">更新时间</th>
                  <th className="px-3 py-[9px]" />
                </tr>
              </thead>
              <tbody>
                {list.items.map((acc) => (
                  <tr
                    key={acc.id}
                    className="cursor-pointer border-t border-line hover:bg-soft"
                    onClick={() => navigate(`/simulation/${acc.id}`)}
                  >
                    <td className="px-4 py-[11px] font-bold">{acc.name}</td>
                    <td className="px-3 py-[11px] text-muted">
                      {acc.strategy_name} · v{acc.version_number}
                    </td>
                    <td className="px-3 py-[11px]">{MARKET_LABEL[acc.market] ?? acc.market}</td>
                    <td className="px-3 py-[11px]">
                      <SimStatusBadge status={acc.status} />
                    </td>
                    <td className="px-3 py-[11px] text-muted">{formatDateTime(acc.updated_at)}</td>
                    <td className="px-3 py-[11px] text-right">
                      <Icon name="right" size={15} className="text-muted" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ListState>
        </Card>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent title="新建仿真盘">
          {form.loading ? (
            <Empty title="正在加载策略…" className="py-8" />
          ) : form.error ? (
            <Empty title="策略加载失败" description={(form.error as Error)?.message ?? String(form.error)} className="py-6">
              <Button variant="link" onClick={() => setForm((s) => ({ ...s, strategies: null, error: null }))}>重试</Button>
            </Empty>
          ) : !(form.strategies ?? []).length ? (
            <Empty title="暂无可仿真的策略" description="先在策略库保存一个股票或期货策略版本（ETF 策略不可仿真）。" className="py-6">
              <Button variant="primary" onClick={() => { setDialogOpen(false); navigate('/strategies') }}>打开策略库</Button>
            </Empty>
          ) : (
            <form className="grid gap-3.5" onSubmit={(e) => void submitCreate(e)}>
              <label className="grid gap-1.5 text-[0.9rem] font-semibold">
                绑定策略
                <SelectRoot value={form.strategyId ?? undefined} onValueChange={pickStrategy}>
                  <SelectTrigger>
                    <SelectValue placeholder="选择策略" />
                  </SelectTrigger>
                  <SelectContent>
                    {(form.strategies ?? []).map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name} · {MARKET_LABEL[s.market] ?? s.market}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </SelectRoot>
              </label>
              <label className="grid gap-1.5 text-[0.9rem] font-semibold">
                策略版本
                <SelectRoot value={form.versionId ?? undefined} onValueChange={(v) => setForm((s) => ({ ...s, versionId: v }))}>
                  <SelectTrigger disabled={!currentVersions.length}>
                    <SelectValue placeholder="选择版本" />
                  </SelectTrigger>
                  <SelectContent>
                    {currentVersions.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        v{v.version_number} · {v.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </SelectRoot>
              </label>
              <div className="grid gap-3.5 sm:grid-cols-2">
                <label className="grid gap-1.5 text-[0.9rem] font-semibold">
                  初始资金（元）
                  <Input type="number" min={1000} step={1000} value={form.initCash} onChange={(e) => setForm((s) => ({ ...s, initCash: e.target.value }))} required />
                </label>
                <label className="grid gap-1.5 text-[0.9rem] font-semibold">
                  账户名称
                  <Input maxLength={40} placeholder="如 行业轮动观察" value={form.name} onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))} />
                </label>
              </div>
              <p className="text-[0.85rem] text-muted">账户绑定所选版本，使用虚拟资金；每用户最多 5 个仿真账户。</p>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setDialogOpen(false)}>取消</Button>
                <Button type="submit" variant="primary" disabled={form.submitting}>{form.submitting ? '创建中…' : '创建账户'}</Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
