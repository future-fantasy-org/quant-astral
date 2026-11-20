/*
 * 策略详情 —— prototype/sol-6.2/research.js detail(asset)（backtest 侧）。
 * 左：参数设置（回测参数表单 + 代码编辑器：校验/保存/版本）| 历史版本
 * 右：历史运行下拉 + 嵌入 RunReport + 重跑/AI 优化/AI 修复/参数调优入口。
 */
import * as React from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Icon } from '@/lib/icons'
import { Input, Select } from '@/components/ui/input'
import { SkeletonRows } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toast'
import RunReport from '@/components/report/RunReport'
import type { CodeValidateError, CodeValidateResult, Page, RunSnapshot, StrategyAsset } from '@/types/api'
import {
  CodeEditor,
  ErrorNote,
  Field,
  MarketBadge,
  PageHead,
  RunStatusBadge,
  SectionHead,
  VersionList,
  isRunActive,
  patchWithRevisionRetry,
  useAiAction,
  useApi,
  useInterval,
  ymdCompact,
  ymdDash,
} from './shared'

const BENCHMARKS = [
  ['SH000001', '上证指数'],
  ['SH000300', '沪深300'],
  ['SH000905', '中证500'],
  ['SH000852', '中证1000'],
  ['', '无基准'],
] as const

interface Draft {
  name: string
  description: string
  code: string
  bt: {
    period_start: string
    period_end: string
    init_balance: string
    frequency: string
    commission_rate: string
    slippage: string
    margin_rate: string
    standard_symbol: string
  }
}

function draftFromAsset(asset: StrategyAsset): Draft {
  const bt = asset.parameters?.backtest ?? {}
  return {
    name: asset.name,
    description: asset.description,
    code: asset.code,
    bt: {
      period_start: ymdDash(String(bt.period_start ?? '')),
      period_end: ymdDash(String(bt.period_end ?? '')),
      init_balance: String(bt.init_balance ?? 1000000),
      frequency: String(bt.frequency ?? '1d'),
      commission_rate: String(bt.commission_rate ?? 1),
      slippage: String(bt.slippage ?? 0),
      margin_rate: String(bt.margin_rate ?? 1),
      standard_symbol: String(bt.standard_symbol ?? 'SH000001'),
    },
  }
}

function draftDirty(asset: StrategyAsset | null, draft: Draft | null): boolean {
  if (!asset || !draft) return false
  const base = draftFromAsset(asset)
  return (
    base.name !== draft.name ||
    base.description !== draft.description ||
    base.code !== draft.code ||
    Object.keys(base.bt).some((key) => base.bt[key as keyof Draft['bt']] !== draft.bt[key as keyof Draft['bt']])
  )
}

export default function StrategyDetailPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const ai = useAiAction()

  const assetState = useApi(() => api.get<StrategyAsset>(`/strategy/${id}`), [id])
  const runsState = useApi(() => api.get<Page<RunSnapshot>>(`/strategy/runs/${id}`, { limit: 50 }), [id])
  const asset = assetState.data
  const runs = runsState.data?.items ?? []

  const [tab, setTab] = React.useState<'params' | 'versions'>('params')
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [validation, setValidation] = React.useState<{ checked: boolean; errors: CodeValidateError[] } | null>(null)
  const [errorLine, setErrorLine] = React.useState<number | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(searchParams.get('run'))
  const [snapshotRun, setSnapshotRun] = React.useState<RunSnapshot | null>(null)

  // 资产加载/变更 → 重建草稿
  React.useEffect(() => {
    if (asset) {
      setDraft(draftFromAsset(asset))
      setValidation(null)
      setErrorLine(null)
    }
  }, [asset?.id, asset?.revision]) // eslint-disable-line react-hooks/exhaustive-deps

  // 运行列表就位 → 默认选中最近一次（或 ?run= 指定）
  React.useEffect(() => {
    if (!runs.length) return
    setSelectedRunId((current) => (current && runs.some((r) => r.id === current) ? current : runs[0].id))
  }, [runs]) // eslint-disable-line react-hooks/exhaustive-deps

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? null
  useInterval(() => runsState.reload(), runs.some((r) => isRunActive(r.status)), 4000)

  const reloadAsset = React.useCallback(async () => {
    const fresh = await api.get<StrategyAsset>(`/strategy/${id}`)
    assetState.setData(fresh)
    return fresh.revision
  }, [id, assetState])

  if (assetState.loading && !asset) {
    return <SkeletonRows rows={8} className="p-4" />
  }
  if (assetState.error || !asset || !draft) {
    return (
      <Card className="grid justify-items-center gap-2 py-12 text-center">
        <strong>策略加载失败</strong>
        <p className="text-sm text-muted">{(assetState.error as Error)?.message ?? '策略不存在'}</p>
        <div className="flex gap-2">
          <Button size="sm" onClick={assetState.reload}>
            重试
          </Button>
          <Button size="sm" onClick={() => navigate('/strategies')}>
            返回策略库
          </Button>
        </div>
      </Card>
    )
  }

  const dirty = draftDirty(asset, draft)

  const validateCode = async () => {
    try {
      setBusy(true)
      const res = await api.post<CodeValidateResult>('/strategy/validate-code', {
        code: draft.code,
        market: asset.market,
        reference_market: asset.reference_market,
        scope: 'full',
      })
      setValidation({ checked: true, errors: res.ok ? [] : res.errors })
      if (res.ok) toast('代码校验通过')
      else setErrorLine(res.errors.find((e) => e.line)?.line ?? null)
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const saveDraft = async () => {
    try {
      setBusy(true)
      await patchWithRevisionRetry(
        asset.revision,
        (revision) =>
          api.patch(`/strategy/${asset.id}`, {
            name: draft.name.trim() || asset.name,
            description: draft.description.trim(),
            code: draft.code,
            parameters: {
              backtest: {
                period_start: ymdCompact(draft.bt.period_start) || undefined,
                period_end: ymdCompact(draft.bt.period_end) || undefined,
                init_balance: Number(draft.bt.init_balance) || undefined,
                frequency: draft.bt.frequency,
                commission_rate: Number(draft.bt.commission_rate) || undefined,
                slippage: Number(draft.bt.slippage) || 0,
                margin_rate: Number(draft.bt.margin_rate) || undefined,
                standard_symbol: draft.bt.standard_symbol,
              },
            },
            revision,
          }),
        reloadAsset,
      )
      toast('草稿已保存')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const runBacktest = async (override?: Partial<Record<string, unknown>>) => {
    try {
      setBusy(true)
      const res = await api.post<{ run_id: string }>(
        `/strategy/run-backtest/${asset.id}`,
        {
          backtest: {
            period_start: ymdCompact(draft.bt.period_start) || undefined,
            period_end: ymdCompact(draft.bt.period_end) || undefined,
            init_balance: Number(draft.bt.init_balance) || undefined,
            frequency: draft.bt.frequency,
            commission_rate: Number(draft.bt.commission_rate) || undefined,
            slippage: Number(draft.bt.slippage) || 0,
            margin_rate: Number(draft.bt.margin_rate) || undefined,
            standard_symbol: draft.bt.standard_symbol,
            ...override,
          },
        },
        { idempotencyKey: `bt-${asset.id}-${Date.now()}` },
      )
      toast('回测已提交')
      setSelectedRunId(res.run_id)
      runsState.reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const rerunSelected = async () => {
    if (!selectedRun) return
    try {
      setBusy(true)
      const res = await api.post<{ run_id: string }>(
        `/strategy/run-backtest/${asset.id}`,
        { backtest: { ...(selectedRun.params?.backtest ?? {}) } },
        { idempotencyKey: `re-${asset.id}-${Date.now()}` },
      )
      toast('已按该次运行参数重新回测')
      setSelectedRunId(res.run_id)
      runsState.reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const saveVersionFromRun = async () => {
    if (!selectedRun) return
    try {
      setBusy(true)
      await api.post(`/strategy/${asset.id}/versions`, { run_id: selectedRun.id })
      toast('已用该运行保存版本')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-4">
      <PageHead
        title={asset.name}
        description={asset.description || '编辑参数与代码，查看独立保存的运行结果。'}
        actions={
          <>
            <Button onClick={() => void ai(`/strategy/${asset.id}/ai-optimize`, `优化策略「${asset.name}」`, navigate)}>
              <Icon name="spark" size={14} /> 在对话中优化
            </Button>
            <Button onClick={() => void ai(`/strategy/${asset.id}/ai-repair`, `修复策略「${asset.name}」`, navigate)}>
              AI 修复
            </Button>
            <Button variant="primary" onClick={() => navigate(`/tuning?strategy=${asset.id}`)}>
              <Icon name="tune" size={14} /> 参数调优
            </Button>
          </>
        }
      />

      <div className="mb-1 flex items-center gap-2.5">
        <Button size="sm" variant="ghost" onClick={() => navigate('/strategies')}>
          ‹ 返回策略库
        </Button>
        <MarketBadge market={asset.market} reference={asset.reference_market} />
        <span className="text-xs text-muted tnum">修订 r{asset.revision}</span>
      </div>

      <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(290px,1.04fr)_minmax(280px,1fr)]">
        {/* 左：参数与代码 / 历史版本 */}
        <Card className="min-w-0">
          <div className="mb-4 inline-flex flex-wrap gap-[5px]">
            {(
              [
                ['params', '参数与代码'],
                ['versions', '历史版本'],
              ] as Array<[string, string]>
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={tab === value}
                onClick={() => setTab(value as 'params' | 'versions')}
                className={`cursor-pointer rounded-[7px] px-[11px] py-1.5 font-semibold ${tab === value ? 'bg-tint text-accent-strong' : 'text-muted hover:bg-soft'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'versions' ? (
            <VersionList
              assetKind="strategy"
              assetId={asset.id}
              onRestored={() => {
                void reloadAsset()
                runsState.reload()
              }}
            />
          ) : (
            <div className="grid gap-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label="名称">
                  <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={40} />
                </Field>
                <Field label="说明">
                  <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={120} />
                </Field>
              </div>

              <details className="rounded-[10px] border border-line px-3 py-2.5" open>
                <summary className="cursor-pointer text-[0.92rem] font-semibold">回测参数（字段与后端一致）</summary>
                <div className="mt-2.5 grid grid-cols-2 gap-3">
                  <Field label="period_start 开始日期">
                    <Input type="date" value={draft.bt.period_start} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, period_start: e.target.value } })} />
                  </Field>
                  <Field label="period_end 结束日期">
                    <Input type="date" value={draft.bt.period_end} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, period_end: e.target.value } })} />
                  </Field>
                  <Field label="init_balance 初始资金（元）">
                    <Input type="number" min={1000} value={draft.bt.init_balance} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, init_balance: e.target.value } })} />
                  </Field>
                  <Field label="frequency 频率">
                    <Select value={draft.bt.frequency} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, frequency: e.target.value } })}>
                      <option value="1d">1d · 日线</option>
                    </Select>
                  </Field>
                  <Field label="commission_rate 手续费倍率">
                    <Input type="number" min={0} step={0.1} value={draft.bt.commission_rate} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, commission_rate: e.target.value } })} />
                  </Field>
                  <Field label="slippage 滑点">
                    <Input type="number" min={0} step={0.01} value={draft.bt.slippage} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, slippage: e.target.value } })} />
                  </Field>
                  <Field label="margin_rate 保证金倍率">
                    <Input type="number" min={0.1} step={0.1} value={draft.bt.margin_rate} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, margin_rate: e.target.value } })} />
                  </Field>
                  <Field label="standard_symbol 基准">
                    <Select value={draft.bt.standard_symbol} onChange={(e) => setDraft({ ...draft, bt: { ...draft.bt, standard_symbol: e.target.value } })}>
                      {BENCHMARKS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              </details>

              <Field label="策略代码（需定义 STRATEGY_PARAMS / initialize / handle_bar）">
                <CodeEditor
                  value={draft.code}
                  onChange={(code) => {
                    setDraft({ ...draft, code })
                    setValidation(null)
                  }}
                  errorLines={errorLine ? [errorLine] : []}
                  ariaLabel="策略代码"
                />
              </Field>

              <div>
                {validation?.checked ? (
                  validation.errors.length ? (
                    <div className="grid gap-1.5" role="alert">
                      {validation.errors.map((error, index) => (
                        <button
                          key={index}
                          type="button"
                          className="cursor-pointer rounded-md bg-[var(--bad-bg)] px-2 py-1 text-left text-[0.82rem] text-negative"
                          onClick={() => setErrorLine(error.line ?? null)}
                        >
                          {error.line ? `第 ${error.line}${error.col ? `:${error.col}` : ''} 行 · ` : ''}
                          {error.message}
                          {error.category ? `（${error.category}）` : ''}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[0.82rem] text-positive">✓ 代码校验通过</p>
                  )
                ) : (
                  <p className="text-[0.82rem] text-muted">{dirty ? '草稿有未保存修改' : '待校验'}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={validateCode}>
                    校验代码
                  </Button>
                  <Button disabled={busy || !dirty} onClick={saveDraft}>
                    保存草稿
                  </Button>
                </div>
                <Button variant="primary" disabled={busy || !draft.code.trim()} onClick={() => void runBacktest()}>
                  <Icon name="play" size={13} /> 运行回测
                </Button>
              </div>
              <ErrorNote error={null} />
            </div>
          )}
        </Card>

        {/* 右：回测结果 */}
        <Card className="grid gap-0 min-w-0">
          <SectionHead
            title="回测结果"
            note="查看运行时保存的参数与代码。"
            right={selectedRun ? <RunStatusBadge status={selectedRun.status} /> : null}
          />
          {runs.length ? (
            <>
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <Field label="历史运行" className="min-w-[180px] max-w-[290px] flex-1">
                  <Select
                    value={selectedRunId ?? ''}
                    onChange={(e) => {
                      setSelectedRunId(e.target.value)
                      const next = new URLSearchParams(searchParams)
                      next.set('run', e.target.value)
                      setSearchParams(next, { replace: true })
                    }}
                  >
                    {runs.map((run) => (
                      <option key={run.id} value={run.id}>
                        {formatDateTime(run.created_at)} · {run.status} · {run.id.slice(0, 12)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <div className="flex flex-wrap gap-2 pb-0.5">
                  <Button size="sm" disabled={busy} onClick={rerunSelected}>
                    重跑
                  </Button>
                  <Button size="sm" onClick={() => setSnapshotRun(selectedRun)}>
                    参数快照
                  </Button>
                  <Button size="sm" disabled={busy || selectedRun?.status !== 'succeeded'} onClick={saveVersionFromRun}>
                    用此运行存版本
                  </Button>
                </div>
              </div>
              <div className="-m-4 overflow-hidden rounded-card">
                {selectedRunId ? (
                  <RunReport key={selectedRunId} runId={selectedRunId} title={asset.name} />
                ) : null}
              </div>
            </>
          ) : (
            <div className="grid place-items-center gap-2 py-10 text-center">
              <strong>暂无回测结果</strong>
              <p className="text-sm text-muted">检查左侧草稿并提交运行后，结果会显示在这里。</p>
              <Button size="sm" variant="primary" disabled={busy || !draft.code.trim()} onClick={() => void runBacktest()}>
                运行第一次回测
              </Button>
            </div>
          )}
        </Card>
      </div>

      {snapshotRun ? (
        <Dialog open onOpenChange={(next) => (next ? null : setSnapshotRun(null))}>
          <DialogContent title={`${asset.name} · 运行快照`}>
            <pre className="max-h-[60vh] overflow-auto rounded-lg bg-soft p-3 font-mono text-[0.8rem]">
              {JSON.stringify({ params: snapshotRun.params, data_source: snapshotRun.data_source, data_version: snapshotRun.data_version }, null, 2)}
            </pre>
            {snapshotRun.code ? (
              <details className="mt-3 rounded-lg border border-line">
                <summary className="cursor-pointer px-3 py-2 text-[0.9rem] font-semibold">代码快照</summary>
                <pre className="max-h-[300px] overflow-auto rounded-b-lg bg-soft p-3 font-mono text-[0.8rem]">{snapshotRun.code}</pre>
              </details>
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
