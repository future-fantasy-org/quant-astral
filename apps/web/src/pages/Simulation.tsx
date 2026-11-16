import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2, Plus } from 'lucide-react'
import { api } from '@/lib/api'
import type { Page, SimulationAccount, VersionedStrategy } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { MarketBadge } from '@/components/MarketBadge'
import { StatusBadge } from '@/components/StatusBadge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/input'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyPane, ErrorPane, SkeletonCards } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { fmtDateTime } from '@/lib/format'

export default function SimulationPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState<SimulationAccount[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [searchParams] = useSearchParams()

  const load = useCallback(async () => {
    setError(null)
    try {
      const p = await api.get<Page<SimulationAccount>>('/simulation-accounts', { offset: 0, limit: 50 })
      setItems(p.items)
    } catch (e) {
      setError(e)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 从策略版本「创建仿真」深链进入时自动打开新建弹窗
  useEffect(() => {
    if (searchParams.get('strategy')) setCreateOpen(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader
        title="仿真盘"
        description="用已保存的策略版本在加速模拟时钟下运行，观察持仓、委托与成交。虚拟资金，不接入真实交易。"
        actions={
          <Button variant="default" onClick={() => setCreateOpen(true)}>
            <Plus /> 新建仿真账户
          </Button>
        }
      />
      {error ? (
        <ErrorPane error={error} onRetry={load} />
      ) : items == null ? (
        <SkeletonCards n={3} />
      ) : items.length === 0 ? (
        <EmptyPane
          title="还没有仿真账户"
          hint="选择一个已保存版本的策略（股票或期货），配置初始资金后创建。ETF 策略暂不支持仿真。每用户最多 5 个账户。"
          action={
            <Button size="sm" variant="outline" onClick={() => navigate('/strategies')}>
              去策略库保存版本
            </Button>
          }
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          {items.map((a) => (
            <button
              key={a.id}
              onClick={() => navigate(`/simulation/${a.id}`)}
              className="group rounded-2xl border border-line bg-surface p-4 text-left transition-all hover:-translate-y-px hover:border-accent/35 hover:shadow-panel"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="truncate text-[14px] font-semibold text-ink group-hover:text-accent-strong">{a.name}</h3>
                <StatusBadge status={a.status} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                <MarketBadge market={a.market} />
                <span className="truncate">策略 {a.strategy_name}</span>
                <Badge variant="outline">v{a.version_number}</Badge>
              </div>
              <p className="mt-2.5 border-t border-line pt-2 text-[11px] text-muted/70">更新于 {fmtDateTime(a.updated_at)}</p>
            </button>
          ))}
        </div>
      )}
      <CreateSimDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={() => void load()} prefill={{ strategyId: searchParams.get('strategy'), versionId: searchParams.get('version') }} />
    </div>
  )
}

function CreateSimDialog({
  open,
  onOpenChange,
  onCreated,
  prefill,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  onCreated: () => void
  prefill?: { strategyId?: string | null; versionId?: string | null } | null
}) {
  const [strategies, setStrategies] = useState<VersionedStrategy[]>([])
  const [strategyId, setStrategyId] = useState('')
  const [versionId, setVersionId] = useState('')
  const [name, setName] = useState('')
  const [initCash, setInitCash] = useState(1_000_000)
  const [submitting, setSubmitting] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    if (open && !loaded) {
      api
        .get<Page<VersionedStrategy>>('/strategy/versioned-page', { offset: 0, limit: 50 })
        .then((p) => {
          const eligible = p.items.filter((s) => s.market === 'stock' || s.market === 'futures')
          setStrategies(eligible)
          if (prefill?.strategyId && eligible.some((x) => x.id === prefill.strategyId)) {
            setStrategyId(prefill.strategyId)
            const st = eligible.find((x) => x.id === prefill.strategyId)!
            if (prefill.versionId && st.versions.some((v) => v.id === prefill.versionId)) setVersionId(prefill.versionId)
            else setVersionId(st.versions[0]?.id ?? '')
          }
          setLoaded(true)
        })
        .catch((e) => toast.error((e as Error).message))
    }
  }, [open, loaded, prefill])

  const selected = strategies.find((s) => s.id === strategyId)

  const submit = async () => {
    if (!strategyId || !versionId) {
      toast.error('请选择策略与版本')
      return
    }
    setSubmitting(true)
    try {
      const res = await api.post<{ id: string }>('/simulation-accounts', {
        strategy_id: strategyId,
        version_id: versionId,
        name: name.trim() || undefined,
        init_cash: initCash,
      })
      toast.success('仿真账户已创建（初始状态：已停止）')
      onOpenChange(false)
      onCreated()
      navigate(`/simulation/${res.id}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (v) setLoaded(false) }}>
      <DialogContent className="w-[min(28rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>新建仿真账户</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          <Field label="策略（仅显示有已保存版本的股票/期货策略）">
            <Select
              value={strategyId}
              onChange={(e) => {
                setStrategyId(e.target.value)
                setVersionId('')
              }}
            >
              <option value="">选择策略…</option>
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}（{s.market === 'stock' ? '股票' : '期货'}）
                </option>
              ))}
            </Select>
          </Field>
          <Field label="策略版本" hint="运行中的账户将按该版本的冻结源码执行">
            <Select value={versionId} onChange={(e) => setVersionId(e.target.value)} disabled={!selected}>
              <option value="">选择版本…</option>
              {selected?.versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version_number} · {v.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="账户名称">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="可选" />
            </Field>
            <Field label="初始资金（元）">
              <Input type="number" min={1} value={initCash} onChange={(e) => setInitCash(Number(e.target.value))} />
            </Field>
          </div>
          <p className="rounded-lg bg-surface-3/70 px-3 py-2 text-xs leading-relaxed text-muted">
            账户创建后处于「已停止」状态；启动后以加速模拟时钟运行（每真实秒约 60 个合成分钟 bar）。停止不自动平仓。
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button variant="default" disabled={!strategyId || !versionId || initCash <= 0 || submitting} onClick={() => void submit()}>
            {submitting && <Loader2 className="animate-spin" />}
            创建账户
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
