/*
 * 因子详情 —— prototype/sol-6.2/research.js detail(asset)（factor 侧）。
 * 左：参数设置（公式|Python 切换保留文本、分析参数、代码编辑器：校验/保存/版本）| 历史版本
 * 右：历史分析下拉 + 嵌入 RunReport + 重跑分析 / 转为策略 / AI 优化。
 */
import * as React from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Icon } from '@/lib/icons'
import { Input, Select } from '@/components/ui/input'
import { SkeletonRows } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toast'
import RunReport from '@/components/report/RunReport'
import type { CodeValidateError, CodeValidateResult, FactorAsset, FactorRunDetail, Page, RunSnapshot } from '@/types/api'
import {
  CodeEditor,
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
  ymdDash,
} from './shared'

const DEFAULT_ANALYSIS = {
  period_start: '2025-01-01',
  period_end: '2025-10-01',
  adjustment_cycle: 5,
  group_number: 5,
  factor_direction: 1,
  stock_pool: '沪深300',
}

interface Draft {
  name: string
  description: string
  code_type: string
  code: string
  analysis: {
    period_start: string
    period_end: string
    adjustment_cycle: string
    group_number: string
    factor_direction: string
    stock_pool: string
  }
}

function draftFromAsset(asset: FactorAsset): Draft {
  const a = { ...DEFAULT_ANALYSIS, ...(asset.parameters ?? {}) }
  return {
    name: asset.name,
    description: asset.description,
    code_type: asset.code_type,
    code: asset.code,
    analysis: {
      period_start: ymdDash(String(a.period_start ?? DEFAULT_ANALYSIS.period_start)) || DEFAULT_ANALYSIS.period_start,
      period_end: ymdDash(String(a.period_end ?? DEFAULT_ANALYSIS.period_end)) || DEFAULT_ANALYSIS.period_end,
      adjustment_cycle: String(a.adjustment_cycle ?? DEFAULT_ANALYSIS.adjustment_cycle),
      group_number: String(a.group_number ?? DEFAULT_ANALYSIS.group_number),
      factor_direction: String(a.factor_direction ?? DEFAULT_ANALYSIS.factor_direction),
      stock_pool: String(a.stock_pool ?? DEFAULT_ANALYSIS.stock_pool),
    },
  }
}

function analysisBody(draft: Draft) {
  return {
    period_start: draft.analysis.period_start,
    period_end: draft.analysis.period_end,
    adjustment_cycle: Number(draft.analysis.adjustment_cycle) || DEFAULT_ANALYSIS.adjustment_cycle,
    group_number: Number(draft.analysis.group_number) || DEFAULT_ANALYSIS.group_number,
    factor_direction: Number(draft.analysis.factor_direction) || 1,
    stock_pool: draft.analysis.stock_pool,
  }
}

export default function FactorDetailPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const ai = useAiAction()

  const assetState = useApi(() => api.get<FactorAsset>(`/factor/${id}`), [id])
  const runsState = useApi(() => api.get<Page<RunSnapshot>>(`/factor/runs/${id}`, { limit: 50 }), [id])
  const asset = assetState.data
  const runs = runsState.data?.items ?? []

  const [tab, setTab] = React.useState<'params' | 'versions'>('params')
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [validation, setValidation] = React.useState<{ checked: boolean; errors: CodeValidateError[] } | null>(null)
  const [errorLine, setErrorLine] = React.useState<number | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(searchParams.get('run'))
  const [snapshotRun, setSnapshotRun] = React.useState<RunSnapshot | null>(null)
  const [convertOpen, setConvertOpen] = React.useState(false)
  const [convertName, setConvertName] = React.useState('')
  const [convertDesc, setConvertDesc] = React.useState('')

  React.useEffect(() => {
    if (asset) {
      setDraft(draftFromAsset(asset))
      setValidation(null)
      setErrorLine(null)
    }
  }, [asset?.id, asset?.revision]) // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (!runs.length) return
    setSelectedRunId((current) => (current && runs.some((r) => r.id === current) ? current : runs[0].id))
  }, [runs]) // eslint-disable-line react-hooks/exhaustive-deps

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? null
  useInterval(() => runsState.reload(), runs.some((r) => isRunActive(r.status)), 4000)

  const reloadAsset = React.useCallback(async () => {
    const fresh = await api.get<FactorAsset>(`/factor/${id}`)
    assetState.setData(fresh)
    return fresh.revision
  }, [id, assetState])

  if (assetState.loading && !asset) {
    return <SkeletonRows rows={8} className="p-4" />
  }
  if (assetState.error || !asset || !draft) {
    return (
      <Card className="grid justify-items-center gap-2 py-12 text-center">
        <strong>因子加载失败</strong>
        <p className="text-sm text-muted">{(assetState.error as Error)?.message ?? '因子不存在'}</p>
        <div className="flex gap-2">
          <Button size="sm" onClick={assetState.reload}>
            重试
          </Button>
          <Button size="sm" onClick={() => navigate('/factors')}>
            返回因子库
          </Button>
        </div>
      </Card>
    )
  }

  const validateCode = async () => {
    try {
      setBusy(true)
      const res = await api.post<CodeValidateResult>('/factor/validate-code', {
        code: draft.code,
        code_type: draft.code_type,
        market: asset.market,
        scope: 'full',
      })
      setValidation({ checked: true, errors: res.ok ? [] : res.errors })
      if (res.ok) toast('因子代码校验通过')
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
          api.patch(`/factor/${asset.id}`, {
            name: draft.name.trim() || asset.name,
            description: draft.description.trim(),
            code: draft.code,
            code_type: draft.code_type,
            parameters: analysisBody(draft),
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

  const runAnalysis = async (override?: Record<string, unknown>) => {
    try {
      setBusy(true)
      const res = await api.post<{ run_id: string }>(
        `/factor/run-analysis/${asset.id}`,
        { ...analysisBody(draft), ...override },
        { idempotencyKey: `fa-${asset.id}-${Date.now()}` },
      )
      toast('因子分析已提交')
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
        `/factor/run-analysis/${asset.id}`,
        { ...(selectedRun.params?.analysis ?? {}) },
        { idempotencyKey: `re-${asset.id}-${Date.now()}` },
      )
      toast('已按该次参数重新分析')
      setSelectedRunId(res.run_id)
      runsState.reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const runDetailHint = selectedRun?.params?.analysis

  return (
    <div className="grid gap-4">
      <PageHead
        title={asset.name}
        description={asset.description || '编辑因子表达式，查看分组收益与 IC 分析。'}
        actions={
          <>
            <Button variant="primary" onClick={() => void ai(`/factor/${asset.id}/ai-optimize`, `优化因子「${asset.name}」`, navigate)}>
              <Icon name="spark" size={14} /> AI 优化
            </Button>
            <Button
              onClick={() => {
                setConvertName(`${asset.name}选股策略`)
                setConvertDesc(`由因子「${asset.name}」转化生成`)
                setConvertOpen(true)
              }}
            >
              转为策略
            </Button>
          </>
        }
      />

      <div className="mb-1 flex items-center gap-2.5">
        <Button size="sm" variant="ghost" onClick={() => navigate('/factors')}>
          ‹ 返回因子库
        </Button>
        <MarketBadge market={asset.market} />
        <Badge tone="outline">{asset.code_type === 'python' ? 'Python' : '公式'}</Badge>
        <span className="text-xs text-muted tnum">修订 r{asset.revision}</span>
      </div>

      <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(290px,1.04fr)_minmax(280px,1fr)]">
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
            <VersionList assetKind="factor" assetId={asset.id} onRestored={() => void reloadAsset()} />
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
                <summary className="cursor-pointer text-[0.92rem] font-semibold">分析参数（字段与后端一致）</summary>
                <div className="mt-2.5 grid grid-cols-2 gap-3">
                  <Field label="period_start 开始日期">
                    <Input type="date" value={draft.analysis.period_start} onChange={(e) => setDraft({ ...draft, analysis: { ...draft.analysis, period_start: e.target.value } })} />
                  </Field>
                  <Field label="period_end 结束日期">
                    <Input type="date" value={draft.analysis.period_end} onChange={(e) => setDraft({ ...draft, analysis: { ...draft.analysis, period_end: e.target.value } })} />
                  </Field>
                  <Field label="adjustment_cycle 调仓周期（天）">
                    <Input type="number" min={1} value={draft.analysis.adjustment_cycle} onChange={(e) => setDraft({ ...draft, analysis: { ...draft.analysis, adjustment_cycle: e.target.value } })} />
                  </Field>
                  <Field label="group_number 分组数">
                    <Input type="number" min={2} max={20} value={draft.analysis.group_number} onChange={(e) => setDraft({ ...draft, analysis: { ...draft.analysis, group_number: e.target.value } })} />
                  </Field>
                  <Field label="factor_direction 方向">
                    <Select value={draft.analysis.factor_direction} onChange={(e) => setDraft({ ...draft, analysis: { ...draft.analysis, factor_direction: e.target.value } })}>
                      <option value="1">正向</option>
                      <option value="-1">反向</option>
                    </Select>
                  </Field>
                  <Field label="stock_pool 标的池">
                    <Select value={draft.analysis.stock_pool} onChange={(e) => setDraft({ ...draft, analysis: { ...draft.analysis, stock_pool: e.target.value } })}>
                      <option value="沪深300">沪深300</option>
                      <option value="中证500">中证500</option>
                      <option value="全市场">全市场</option>
                    </Select>
                  </Field>
                </div>
              </details>

              <Field label="表达形式（切换保留代码文本）">
                <Select
                  className="w-auto"
                  value={draft.code_type}
                  onChange={(e) => {
                    setDraft({ ...draft, code_type: e.target.value })
                    setValidation(null)
                  }}
                >
                  <option value="formula">公式表达式</option>
                  <option value="python">Python 类</option>
                </Select>
              </Field>

              <Field label={draft.code_type === 'python' ? '因子代码（需定义唯一 Factor 子类）' : '因子表达式（close / delay / rank …）'}>
                <CodeEditor
                  value={draft.code}
                  onChange={(code) => {
                    setDraft({ ...draft, code })
                    setValidation(null)
                  }}
                  errorLines={errorLine ? [errorLine] : []}
                  ariaLabel="因子代码"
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
                    <p className="text-[0.82rem] text-positive">✓ 因子代码校验通过</p>
                  )
                ) : (
                  <p className="text-[0.82rem] text-muted">待校验</p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={validateCode}>
                    校验代码
                  </Button>
                  <Button disabled={busy} onClick={saveDraft}>
                    保存草稿
                  </Button>
                </div>
                <Button variant="primary" disabled={busy || !draft.code.trim()} onClick={() => void runAnalysis()}>
                  <Icon name="play" size={13} /> 运行分析
                </Button>
              </div>
            </div>
          )}
        </Card>

        <Card className="grid min-w-0 gap-0">
          <SectionHead
            title="因子分析结果"
            note="查看运行时保存的参数与代码。"
            right={selectedRun ? <RunStatusBadge status={selectedRun.status} /> : null}
          />
          {runs.length ? (
            <>
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <Field label="历史分析" className="min-w-[180px] max-w-[290px] flex-1">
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
                    重跑分析
                  </Button>
                  <Button size="sm" onClick={() => setSnapshotRun(selectedRun)}>
                    参数快照
                  </Button>
                </div>
              </div>
              {runDetailHint ? (
                <p className="mb-1 text-xs text-muted tnum">
                  区间 {String(runDetailHint.period_start ?? '—')} ~ {String(runDetailHint.period_end ?? '—')} · 分组 {String(runDetailHint.group_number ?? '—')} · 调仓 {String(runDetailHint.adjustment_cycle ?? '—')} 天
                </p>
              ) : null}
              <div className="-m-4 overflow-hidden rounded-card">
                {selectedRunId ? <RunReport key={selectedRunId} runId={selectedRunId} title={asset.name} /> : null}
              </div>
            </>
          ) : (
            <div className="grid place-items-center gap-2 py-10 text-center">
              <strong>暂无因子分析结果</strong>
              <p className="text-sm text-muted">检查左侧表达式并提交分析后，结果会显示在这里。</p>
              <Button size="sm" variant="primary" disabled={busy || !draft.code.trim()} onClick={() => void runAnalysis()}>
                运行第一次分析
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

      {convertOpen ? (
        <Dialog open onOpenChange={(next) => (next ? null : setConvertOpen(false))}>
          <DialogContent title="因子转策略">
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault()
                try {
                  setBusy(true)
                  const res = await api.post<{ strategy_id: string }>(`/factor/${asset.id}/to-strategy`, {
                    name: convertName.trim() || `${asset.name}选股策略`,
                    description: convertDesc.trim(),
                    market: asset.market,
                  })
                  toast('策略草稿已建立')
                  navigate(`/strategies/${res.strategy_id}`)
                } catch (err) {
                  toast.error((err as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <p className="text-sm text-muted">用「{asset.name}」的因子排名建立一个策略草稿，关联会话由 Agent 继续完善代码。</p>
              <Field label="策略名称">
                <Input value={convertName} onChange={(e) => setConvertName(e.target.value)} maxLength={40} autoFocus />
              </Field>
              <Field label="说明">
                <Input value={convertDesc} onChange={(e) => setConvertDesc(e.target.value)} maxLength={120} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setConvertOpen(false)}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={busy}>
                  生成策略草稿
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}

// 类型引用（避免未使用告警：FactorRunDetail 供未来扩展）
export type { FactorRunDetail }
