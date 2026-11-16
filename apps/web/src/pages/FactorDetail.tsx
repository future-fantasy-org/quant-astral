import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft, Bot, Check, ChevronDown, Loader2, Pencil, Play, RefreshCw, Save, Sparkles,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import type { FactorAnalysisParams, FactorDetail, FactorRunDetail, FactorRunSummary, Page, ValidateResult, VersionSummary } from '@/types/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, Td, Th, Tr } from '@/components/ui/table'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { Progress } from '@/components/ui/progress'
import { MetricCard } from '@/components/MetricCard'
import { MarketBadge } from '@/components/MarketBadge'
import { StatusBadge, isActiveStatus } from '@/components/StatusBadge'
import { CodeEditor } from '@/components/CodeEditor'
import { Chart, chartColors, seriesPalette } from '@/components/Chart'
import { useRunStream } from '@/components/useRunStream'
import { toast } from '@/components/ui/toast'
import { fmtDateTime, fmtNum, pValue } from '@/lib/format'

const DEFAULT_PARAMS: FactorAnalysisParams = {
  period_start: '2022-01-01',
  period_end: '2024-12-31',
  adjustment_cycle: 5,
  group_number: 5,
  factor_direction: 1,
  stock_pool: '沪深300',
  market_type: null,
}

const STAGE_LABEL: Record<string, string> = {
  loading_data: '加载行情数据',
  running: '计算因子值',
  calculating: 'IC 与分组分析',
  archiving: '归档结果',
}

export default function FactorDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [detail, setDetail] = useState<FactorDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [draftCode, setDraftCode] = useState('')
  const [draftCodeType, setDraftCodeType] = useState<'formula' | 'python'>('formula')
  const [draftParams, setDraftParams] = useState<Partial<FactorAnalysisParams>>({})
  const [draftName, setDraftName] = useState('')
  const [draftDesc, setDraftDesc] = useState('')
  const [editingMeta, setEditingMeta] = useState(false)
  const [saving, setSaving] = useState(false)
  const [validation, setValidation] = useState<ValidateResult | null>(null)
  const [validating, setValidating] = useState(false)
  const [running, setRunning] = useState(false)
  const [runs, setRuns] = useState<FactorRunSummary[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [runDetail, setRunDetail] = useState<FactorRunDetail | null>(null)
  const [runDetailLoading, setRunDetailLoading] = useState(false)
  const [versions, setVersions] = useState<VersionSummary[] | null>(null)
  const [saveVersionOpen, setSaveVersionOpen] = useState(false)
  const [versionName, setVersionName] = useState('')
  const [toStrategyOpen, setToStrategyOpen] = useState(false)
  const [showMinorCharts, setShowMinorCharts] = useState(false)

  useEffect(() => {
    if (!id) return
    setError(null)
    setDetail(null)
    setValidation(null)
    api
      .get<FactorDetail>(`/factor/${id}`)
      .then((d) => {
        setDetail(d)
        setDraftCode(d.code)
        setDraftCodeType(d.code_type)
        setDraftParams({ ...DEFAULT_PARAMS, ...d.parameters.analysis })
        setDraftName(d.name)
        setDraftDesc(d.description)
        useApp.getState().setActiveFactor(d.id)
      })
      .catch(setError)
    api
      .get<Page<FactorRunSummary>>(`/factor/runs/${id}`, { offset: 0, limit: 50 })
      .then((p) => {
        setRuns(p.items)
        setSelectedRunId(p.items[0]?.id ?? null)
      })
      .catch(() => setRuns([]))
    api.get<Page<VersionSummary>>(`/factor/${id}/versions`).then((p) => setVersions(p.items)).catch(() => setVersions([]))
  }, [id, reloadKey])

  const loadRunDetail = useCallback(async (runId: string) => {
    setRunDetailLoading(true)
    try {
      setRunDetail(await api.get<FactorRunDetail>(`/factor-runs/${runId}`))
    } catch (e) {
      setError(e)
    } finally {
      setRunDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (selectedRunId) void loadRunDetail(selectedRunId)
    else setRunDetail(null)
  }, [selectedRunId, loadRunDetail])

  const activeRun = runs.find((r) => r.id === selectedRunId)
  const streaming = activeRun ? isActiveStatus(activeRun.status) : false
  const progress = useRunStream(streaming ? selectedRunId : null, (rid) => `/pandaApi/agent_quant/api/factor-runs/${rid}/stream`, () => {
    if (!id) return
    api
      .get<Page<FactorRunSummary>>(`/factor/runs/${id}`, { offset: 0, limit: 50 })
      .then((p) => setRuns(p.items))
      .catch(() => undefined)
    if (selectedRunId) setTimeout(() => void loadRunDetail(selectedRunId), 600)
  })

  const dirty = !!detail && (draftCode !== detail.code || draftCodeType !== detail.code_type || JSON.stringify(draftParams) !== JSON.stringify({ ...DEFAULT_PARAMS, ...detail.parameters.analysis }))

  const validate = async () => {
    if (!detail) return
    setValidating(true)
    try {
      const res = await api.post<ValidateResult>('/factor/validate-code', {
        code: draftCode,
        code_type: draftCodeType,
        market: detail.market,
        scope: 'full',
      })
      setValidation(res)
      if (res.ok) toast.success('校验通过')
      else toast.error(`校验未通过：${res.errors.length} 个错误`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setValidating(false)
    }
  }

  const save = async () => {
    if (!detail || !dirty) return
    setSaving(true)
    try {
      const updated = await api.patch<FactorDetail>(`/factor/${detail.id}`, {
        code: draftCode !== detail.code ? draftCode : undefined,
        code_type: draftCodeType !== detail.code_type ? draftCodeType : undefined,
        parameters: { analysis: draftParams },
        revision: detail.revision,
      })
      setDetail(updated)
      setValidation(null)
      toast.success('已保存')
    } catch (e) {
      const msg = (e as Error).message
      if (msg.includes('冲突') || (e as { code?: number }).code === 40901) {
        toast.error('保存冲突：因子已被修改，正在重新加载', true)
        setReloadKey((k) => k + 1)
      } else toast.error(msg)
    } finally {
      setSaving(false)
    }
  }

  const runAnalysis = async () => {
    if (!detail) return
    setRunning(true)
    try {
      const res = await api.post<{ run_id: string }>(`/factor/run-analysis/${detail.id}`, undefined, { idempotencyKey: crypto.randomUUID() })
      toast.success('分析任务已提交')
      setSelectedRunId(res.run_id)
      setRuns((prev) => [
        {
          id: res.run_id,
          factor_id: detail.id,
          market: detail.market,
          status: 'queued',
          cancel_requested: false,
          params: draftParams as FactorAnalysisParams,
          progress: null,
          metrics: null,
          error: null,
          created_at: new Date().toISOString(),
          finished_at: null,
        },
        ...prev,
      ])
    } catch (e) {
      toast.error((e as Error).message, true)
    } finally {
      setRunning(false)
    }
  }

  const aiOptimize = async () => {
    if (!detail) return
    try {
      const res = await api.post<{ conversation_id: string; run_id: string }>(`/factor/${detail.id}/ai-optimize`)
      useApp.getState().setActiveConversation(res.conversation_id)
      navigate('/')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  if (error && !detail) {
    return (
      <div className="h-full overflow-y-auto p-6">
        <ErrorPane error={error} onRetry={() => setReloadKey((k) => k + 1)} />
      </div>
    )
  }
  if (!detail) return <LoadingPane className="h-full" />

  const fd = runDetail?.factor_data
  const m = runDetail?.metrics

  return (
    <div className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,42fr)_minmax(0,58fr)]">
      {/* 左：编辑与参数 */}
      <div className="min-h-0 overflow-y-auto border-r border-line p-5">
        <div className="flex items-center justify-between">
          <Link to="/factors" className="inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
            <ArrowLeft size={14} /> 返回因子库
          </Link>
          <MarketBadge market={detail.market} />
        </div>

        <div className="group mt-3 flex items-start justify-between gap-2">
          {editingMeta ? (
            <div className="grid w-full gap-2.5 rounded-xl border border-accent/40 bg-surface-2 p-3">
              <Field label="名称">
                <Input value={draftName} onChange={(e) => setDraftName(e.target.value)} />
              </Field>
              <Field label="描述">
                <Textarea rows={2} value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => { setEditingMeta(false); setDraftName(detail.name); setDraftDesc(detail.description) }}>取消</Button>
                <Button size="sm" variant="default" disabled={!draftName.trim()} onClick={async () => {
                  try {
                    await api.patch(`/factor/${detail.id}`, { name: draftName.trim(), description: draftDesc.trim(), revision: detail.revision })
                    setDetail({ ...detail, name: draftName.trim(), description: draftDesc.trim(), revision: detail.revision + 1 })
                    setEditingMeta(false)
                    toast.success('已更新')
                  } catch (e) {
                    toast.error((e as Error).message)
                  }
                }}>保存</Button>
              </div>
            </div>
          ) : (
            <>
              <div className="min-w-0">
                <h1 className="truncate text-[19px] font-bold tracking-tight text-ink">{draftName}</h1>
                <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{draftDesc || '暂无描述'}</p>
              </div>
              <Button variant="ghost" size="iconSm" aria-label="编辑名称与描述" className="opacity-0 group-hover:opacity-100" onClick={() => setEditingMeta(true)}>
                <Pencil />
              </Button>
            </>
          )}
        </div>

        <Tabs defaultValue="params" className="mt-4">
          <TabsList>
            <TabsTrigger value="params">参数与代码</TabsTrigger>
            <TabsTrigger value="versions">历史版本{versions?.length ? ` (${versions.length})` : ''}</TabsTrigger>
          </TabsList>

          <TabsContent value="params">
            <div className="grid grid-cols-2 gap-3">
              <Field label="开始日期">
                <Input type="date" value={String(draftParams.period_start ?? '')} onChange={(e) => setDraftParams({ ...draftParams, period_start: e.target.value })} />
              </Field>
              <Field label="结束日期">
                <Input type="date" value={String(draftParams.period_end ?? '')} onChange={(e) => setDraftParams({ ...draftParams, period_end: e.target.value })} />
              </Field>
              <Field label="调仓周期（天）">
                <Input type="number" min={1} value={Number(draftParams.adjustment_cycle ?? 5)} onChange={(e) => setDraftParams({ ...draftParams, adjustment_cycle: Number(e.target.value) })} />
              </Field>
              <Field label="分组数">
                <Input type="number" min={2} max={20} value={Number(draftParams.group_number ?? 5)} onChange={(e) => setDraftParams({ ...draftParams, group_number: Number(e.target.value) })} />
              </Field>
              <Field label="因子方向">
                <Select value={String(draftParams.factor_direction ?? 1)} onChange={(e) => setDraftParams({ ...draftParams, factor_direction: Number(e.target.value) === -1 ? -1 : 1 })}>
                  <option value="1">正向（值大买入）</option>
                  <option value="-1">反向（值小买入）</option>
                </Select>
              </Field>
              <Field label={detail.market === 'futures' ? '品种范围' : '股票池'}>
                {detail.market === 'futures' ? (
                  <Input value={String(draftParams.market_type ?? '')} onChange={(e) => setDraftParams({ ...draftParams, market_type: e.target.value })} placeholder="主力连续合约" />
                ) : (
                  <Select value={String(draftParams.stock_pool ?? '沪深300')} onChange={(e) => setDraftParams({ ...draftParams, stock_pool: e.target.value })}>
                    <option value="沪深300">沪深300</option>
                    <option value="中证500">中证500</option>
                    <option value="全市场">全市场</option>
                  </Select>
                )}
              </Field>
            </div>

            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-muted">类型</span>
                  <div className="flex rounded-lg bg-surface-3/70 p-0.5">
                    {(['formula', 'python'] as const).map((t) => (
                      <button
                        key={t}
                        onClick={() => setDraftCodeType(t)}
                        className={cn('rounded-md px-2.5 py-1 text-xs font-medium', draftCodeType === t ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink')}
                      >
                        {t === 'formula' ? '公式' : 'Python'}
                      </button>
                    ))}
                  </div>
                </div>
                {dirty && <Badge variant="warn">有未保存修改</Badge>}
              </div>
              <p className="mb-1.5 text-[11px] leading-relaxed text-muted/80">
                切换类型会保留编辑器中的文本，但不会自动转换语义；切换后请修改代码并重新校验。
              </p>
              <CodeEditor
                value={draftCode}
                onChange={setDraftCode}
                errors={validation && !validation.ok ? validation.errors : undefined}
                validating={validating}
                minHeight={200}
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => void validate()} disabled={validating || !draftCode.trim()}>
                {validating && <Loader2 className="animate-spin" />}
                校验
              </Button>
              <Button variant="outline" onClick={() => void save()} disabled={!dirty || saving}>
                {saving ? <Loader2 className="animate-spin" /> : <Save />}
                保存
              </Button>
              <Button variant="default" onClick={() => void runAnalysis()} disabled={running || validation?.ok === false || !draftCode.trim()}>
                {running ? <Loader2 className="animate-spin" /> : <Play />}
                运行分析
              </Button>
              <Button variant="ghost" onClick={() => void aiOptimize()}>
                <Bot /> AI 优化
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="versions">
            {versions == null ? (
              <LoadingPane />
            ) : versions.length === 0 ? (
              <EmptyPane title="暂无保存版本" hint="在右侧成功分析上保存版本，用于回看与对比" />
            ) : (
              <ul className="grid gap-2">
                {versions.map((v) => (
                  <li key={v.id} className="flex items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5">
                    <span className="tnum grid size-8 shrink-0 place-items-center rounded-lg bg-accent-tint text-xs font-bold text-accent-strong">v{v.version_number}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-ink">{v.name}</p>
                      <p className="text-[11px] text-muted">{fmtDateTime(v.created_at)}</p>
                    </div>
                    {v.run_id && (
                      <Button variant="ghost" size="xs" onClick={() => setSelectedRunId(v.run_id!)}>
                        查看分析
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="iconSm"
                      aria-label="重命名版本"
                      onClick={async () => {
                        const name = window.prompt('新版本名称', v.name)
                        if (!name?.trim()) return
                        try {
                          await api.patch(`/factor/${detail.id}/versions/${v.id}`, { name: name.trim() })
                          api.get<Page<VersionSummary>>(`/factor/${detail.id}/versions`).then((p) => setVersions(p.items)).catch(() => undefined)
                          toast.success('已重命名')
                        } catch (e) {
                          toast.error((e as Error).message)
                        }
                      }}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="iconSm"
                      aria-label="删除版本"
                      className="text-down"
                      onClick={async () => {
                        if (!window.confirm(`确定删除版本「${v.name}」？`)) return
                        try {
                          await api.del(`/factor/${detail.id}/versions/${v.id}`)
                          api.get<Page<VersionSummary>>(`/factor/${detail.id}/versions`).then((p) => setVersions(p.items)).catch(() => undefined)
                          toast.success('已删除')
                        } catch (e) {
                          toast.error((e as Error).message)
                        }
                      }}
                    >
                      ✕
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* 右：分析结果 */}
      <div className="min-h-0 overflow-y-auto p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium text-muted">分析</span>
            <Select value={selectedRunId ?? ''} onChange={(e) => setSelectedRunId(e.target.value)} className="w-64" aria-label="选择历史分析" disabled={runs.length === 0}>
              {runs.length === 0 && <option value="">暂无分析</option>}
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {fmtDateTime(r.created_at)} · IC {r.metrics?.ic_mean != null ? fmtNum(r.metrics.ic_mean) : '—'}
                </option>
              ))}
            </Select>
            {activeRun && <StatusBadge status={activeRun.status} />}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={!selectedRunId} onClick={() => selectedRunId && void loadRunDetail(selectedRunId)}>
              <RefreshCw /> 刷新
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setToStrategyOpen(true)} disabled={!fd}>
              <Sparkles /> 转策略
            </Button>
          </div>
        </div>

        {streaming && (
          <div className="mt-3 rounded-xl border border-accent/30 bg-accent-tint/30 px-4 py-3" role="status">
            <div className="flex items-center justify-between text-[13px]">
              <span className="font-medium text-ink">{progress ? `${STAGE_LABEL[progress.stage] ?? progress.stage}` : '分析执行中…'}</span>
              <span className="tnum text-xs text-muted">{progress?.percent != null ? `${progress.percent}%` : ''}</span>
            </div>
            <Progress value={progress?.percent} className="mt-2" indeterminate={progress?.percent == null} />
          </div>
        )}

        {runDetailLoading ? (
          <LoadingPane className="py-20" label="加载分析结果…" />
        ) : !runDetail ? (
          <EmptyPane className="py-20" title="还没有分析结果" hint="在左侧通过校验后点击「运行分析」；样本不足时请扩大时间区间" />
        ) : fd && m ? (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface-2 px-3.5 py-2.5 text-xs text-muted">
              <StatusBadge status={runDetail.status} />
              <span className="tnum">分析于 {fmtDateTime(runDetail.created_at)}</span>
              <span className="tnum">· 区间 {runDetail.params?.period_start} ~ {runDetail.params?.period_end} · 每 {runDetail.params?.adjustment_cycle} 日调仓 · {runDetail.params?.group_number} 组</span>
              <span>· 数据 {runDetail.data_version}</span>
              {dirty && <Badge variant="warn">结果来自历史快照</Badge>}
            </div>
            {runDetail.error && (
              <p role="alert" className="mt-2 rounded-xl bg-down-bg px-3.5 py-2.5 text-xs text-down">分析失败：{runDetail.error}</p>
            )}

            {/* 核心指标 */}
            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
              <MetricCard label="IC 均值" value={fmtNum(m.ic_mean)} hint="因子值与下期收益的秩相关均值口径见产品文档" />
              <MetricCard label="Rank IC" value={fmtNum(m.rank_ic_mean)} />
              <MetricCard label="ICIR" value={fmtNum(m.icir)} />
              <MetricCard label="显著性 p" value={pValue(m.significance_p)} hint="p 越小越显著" />
              <MetricCard label="单调性" value={fmtNum(m.monotonicity)} hint="分组收益随因子值单调程度" />
              <MetricCard label="多空年化" value={m.long_short_annual != null ? `${(m.long_short_annual * 100).toFixed(1)}%` : '—'} tone={m.long_short_annual != null && m.long_short_annual >= 0 ? 'up' : 'down'} />
              <MetricCard label="多空夏普" value={fmtNum(m.long_short_sharpe)} />
              <MetricCard label="多空回撤" value={m.long_short_max_dd != null ? `${(m.long_short_max_dd * 100).toFixed(1)}%` : '—'} tone="down" />
            </div>

            {/* 分组累计收益主图 */}
            <section className="mt-4">
              <h3 className="mb-1.5 text-[13px] font-semibold text-ink">分组累计收益</h3>
              <Chart
                height={300}
                option={{
                    grid: { left: 8, right: 12, top: 30, bottom: 24, containLabel: true },
                    tooltip: { trigger: 'axis' as const },
                    legend: { top: 0, textStyle: { color: chartColors.text, fontSize: 11 } },
                    xAxis: { type: 'category' as const, data: fd.group_return[0]?.cumulative.map((p) => p.ts.slice(0, 10)) ?? [], boundaryGap: false, axisLabel: { color: chartColors.text, fontSize: 10 } },
                    yAxis: { type: 'value' as const, scale: true, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
                    series: fd.group_return.map((g, i) => ({
                      name: `G${g.group}`,
                      type: 'line' as const,
                      showSymbol: false,
                      data: g.cumulative.map((p) => p.value),
                      lineStyle: { width: 1.5, color: seriesPalette[i % seriesPalette.length] },
                      itemStyle: { color: seriesPalette[i % seriesPalette.length] },
                    })),
                }}
              />
            </section>

            {/* 最新因子值 */}
            {fd.last_date_top_factor?.length > 0 && (
              <section className="mt-4">
                <h3 className="mb-1.5 text-[13px] font-semibold text-ink">最新因子值（前 10）</h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>标的</Th>
                      <Th>名称</Th>
                      <Th>因子值</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {fd.last_date_top_factor.slice(0, 10).map((t, i) => (
                      <Tr key={i}>
                        <Td className="font-medium">{t.symbol}</Td>
                        <Td className="text-muted">{t.name}</Td>
                        <Td className="tnum">{fmtNum(t.value, 4)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </section>
            )}

            {/* 多空收益曲线 */}
            <section className="mt-4">
              <h3 className="mb-1.5 text-[13px] font-semibold text-ink">多空组合收益曲线</h3>
              <Chart
                height={240}
                option={{
                    grid: { left: 8, right: 12, top: 30, bottom: 24, containLabel: true },
                    tooltip: { trigger: 'axis' as const },
                    legend: { top: 0, textStyle: { color: chartColors.text, fontSize: 11 } },
                    xAxis: { type: 'category' as const, data: fd.return_chart.long.map((p) => p.ts.slice(0, 10)) ?? [], boundaryGap: false, axisLabel: { color: chartColors.text, fontSize: 10 } },
                    yAxis: { type: 'value' as const, scale: true, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
                    series: (['long', 'short', 'long_short'] as const).map((k, i) => ({
                      name: k === 'long' ? '多头' : k === 'short' ? '空头' : '多空',
                      type: 'line' as const,
                      showSymbol: false,
                      data: fd.return_chart[k].map((p) => p.value),
                      lineStyle: { width: 1.5, color: seriesPalette[i] },
                      itemStyle: { color: seriesPalette[i] },
                    })),
                }}
              />
            </section>

            {/* 次要图表折叠 */}
            <button
              className="mt-4 flex w-full items-center justify-between rounded-xl border border-line bg-surface-2 px-3.5 py-2.5 text-[13px] font-medium text-muted hover:text-ink"
              onClick={() => setShowMinorCharts((v) => !v)}
              aria-expanded={showMinorCharts}
            >
              IC 序列 / 分布 / 衰减 / 自相关
              <ChevronDown size={15} className={cn('transition-transform', showMinorCharts && 'rotate-180')} />
            </button>
            {showMinorCharts && (
              <div className="mt-2.5 grid gap-4">
                <section>
                  <h4 className="mb-1.5 text-xs font-semibold text-muted">IC / Rank IC 序列</h4>
                  <Chart
                    height={220}
                    option={{
                      grid: { left: 8, right: 12, top: 28, bottom: 24, containLabel: true },
                      tooltip: { trigger: 'axis' as const },
                      legend: { top: 0, textStyle: { color: chartColors.text, fontSize: 11 } },
                      xAxis: { type: 'category' as const, data: fd.ic_charts.series.map((s) => s.ts.slice(0, 10)), boundaryGap: false, axisLabel: { color: chartColors.text, fontSize: 10 } },
                      yAxis: { type: 'value' as const, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
                      series: [
                        { name: 'IC', type: 'bar', data: fd.ic_charts.series.map((s) => s.ic), itemStyle: { color: chartColors.accent, opacity: 0.75 } },
                        { name: 'Rank IC', type: 'line', showSymbol: false, data: fd.ic_charts.series.map((s) => s.rank_ic), lineStyle: { width: 1.4, color: '#c9a24b' }, itemStyle: { color: '#c9a24b' } },
                      ],
                    }}
                  />
                </section>
                <section>
                  <h4 className="mb-1.5 text-xs font-semibold text-muted">IC 分布</h4>
                  <Chart
                    height={200}
                    option={{
                      grid: { left: 8, right: 12, top: 16, bottom: 24, containLabel: true },
                      tooltip: {},
                      xAxis: { type: 'category' as const, data: fd.ic_charts.distribution.ic_bins.map((b) => b.toFixed(2)), axisLabel: { color: chartColors.text, fontSize: 10 } },
                      yAxis: { type: 'value' as const, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
                      series: [{ type: 'bar', data: fd.ic_charts.distribution.ic_counts, itemStyle: { color: chartColors.accent, opacity: 0.8 } }],
                    }}
                  />
                </section>
                <section className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold text-muted">IC 衰减</h4>
                    <Chart
                      height={180}
                      option={{
                        grid: { left: 8, right: 12, top: 16, bottom: 24, containLabel: true },
                        tooltip: {},
                        xAxis: { type: 'category' as const, data: fd.ic_charts.decay.map((d) => `L${d.lag}`), axisLabel: { color: chartColors.text, fontSize: 10 } },
                        yAxis: { type: 'value' as const, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
                        series: [{ type: 'line', data: fd.ic_charts.decay.map((d) => d.ic), lineStyle: { color: chartColors.accent, width: 1.6 }, itemStyle: { color: chartColors.accent } }],
                      }}
                    />
                  </div>
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold text-muted">自相关</h4>
                    <Chart
                      height={180}
                      option={{
                        grid: { left: 8, right: 12, top: 16, bottom: 24, containLabel: true },
                        tooltip: {},
                        xAxis: { type: 'category' as const, data: fd.ic_charts.autocorr.map((d) => `L${d.lag}`), axisLabel: { color: chartColors.text, fontSize: 10 } },
                        yAxis: { type: 'value' as const, axisLabel: { color: chartColors.text, fontSize: 10 }, splitLine: { lineStyle: { color: chartColors.line } } },
                        series: [{ type: 'bar', data: fd.ic_charts.autocorr.map((d) => d.value), itemStyle: { color: '#2f9e8f', opacity: 0.8 } }],
                      }}
                    />
                  </div>
                </section>
              </div>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" disabled={runDetail.status !== 'succeeded'} onClick={() => setSaveVersionOpen(true)}>
                <Check /> 保存版本
              </Button>
            </div>
          </>
        ) : (
          <EmptyPane className="py-20" title="本次分析未产出有效数据" hint={runDetail.error ?? '样本不足或区间过短（至少 20 个调仓期）'} />
        )}
      </div>

      {/* 保存版本 */}
      <Dialog open={saveVersionOpen} onOpenChange={setSaveVersionOpen}>
        <DialogContent className="w-[min(24rem,calc(100vw-2rem))]">
          <DialogHeader>
            <DialogTitle>保存因子版本</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <Field label="版本名称">
              <Input value={versionName} onChange={(e) => setVersionName(e.target.value)} placeholder="例如：反转因子-v1" autoFocus />
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveVersionOpen(false)}>取消</Button>
            <Button
              variant="default"
              disabled={!versionName.trim()}
              onClick={async () => {
                try {
                  await api.post(`/factor/${detail.id}/versions`, { run_id: selectedRunId, name: versionName.trim() })
                  toast.success('版本已保存')
                  setSaveVersionOpen(false)
                  setVersionName('')
                  api.get<Page<VersionSummary>>(`/factor/${detail.id}/versions`).then((p) => setVersions(p.items)).catch(() => undefined)
                } catch (e) {
                  toast.error((e as Error).message)
                }
              }}
            >
              保存版本
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ToStrategyDialog open={toStrategyOpen} onOpenChange={setToStrategyOpen} factorId={detail.id} market={detail.market} />
    </div>
  )
}

function ToStrategyDialog({
  open,
  onOpenChange,
  factorId,
  market,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  factorId: string
  market: 'stock' | 'futures'
}) {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [topN, setTopN] = useState(10)
  const [cycle, setCycle] = useState(5)
  const [submitting, setSubmitting] = useState(false)
  useEffect(() => {
    if (open) setName('')
  }, [open])
  const submit = async () => {
    setSubmitting(true)
    try {
      const res = await api.post<{ conversation_id: string }>(`/factor/${factorId}/to-strategy`, {
        name: name.trim(),
        stock_pool: '沪深300',
        top_n: topN,
        adjustment_cycle: cycle,
        factor_direction: 1,
      })
      toast.success('已发起转策略，请在关联会话中查看生成进度')
      onOpenChange(false)
      useApp.getState().setActiveConversation(res.conversation_id)
      navigate('/')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(28rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>因子转策略</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          <p className="rounded-lg bg-accent-tint/60 px-3 py-2 text-xs leading-relaxed text-muted">
            将进入关联会话生成{market === 'futures' ? '期货' : '选股'}策略草稿；转策略<b className="text-ink">不自动回测</b>，生成后需检查代码并单独运行验证。
          </p>
          <Field label="策略名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：反转因子 Top10 选股" autoFocus />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Top-N 持仓数">
              <Input type="number" min={1} value={topN} onChange={(e) => setTopN(Number(e.target.value))} />
            </Field>
            <Field label="调仓周期（天）">
              <Input type="number" min={1} value={cycle} onChange={(e) => setCycle(Number(e.target.value))} />
            </Field>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button variant="default" disabled={!name.trim() || submitting} onClick={() => void submit()}>
            {submitting && <Loader2 className="animate-spin" />}
            生成策略
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
