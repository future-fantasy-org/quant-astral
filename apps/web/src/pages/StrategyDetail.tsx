import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft, Bot, Check, Eye, Loader2, Pencil, Play, RefreshCw, Save, SlidersHorizontal, Sparkles,
} from 'lucide-react'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import type {
  BacktestParams, Page, StrategyDetail, StrategyRunDetail, StrategyRunSummary,
  ValidateResult, VersionSummary,
} from '@/types/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, Td, Th, Tr } from '@/components/ui/table'
import { ConfirmDialog, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'
import { MarketBadge } from '@/components/MarketBadge'
import { StatusBadge, isActiveStatus } from '@/components/StatusBadge'
import { CodeEditor } from '@/components/CodeEditor'
import { RunReport } from '@/components/RunReport'
import { useRunStream } from '@/components/useRunStream'
import { toast } from '@/components/ui/toast'
import { fmtDateTime, fmtDuration, fmtPctPlain, STATUS_LABEL } from '@/lib/format'

const DEFAULT_PARAMS: BacktestParams = {
  period_start: '2022-01-01',
  period_end: '2024-12-31',
  init_balance: 1_000_000,
  standard_symbol: 'SH000001',
  frequency: '1d',
  slippage: 0.001,
  commission_rate: 1,
  margin_rate: 1,
}

export default function StrategyDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [detail, setDetail] = useState<StrategyDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)

  // 草稿
  const [draftCode, setDraftCode] = useState('')
  const [draftParams, setDraftParams] = useState<Partial<BacktestParams>>({})
  const [draftName, setDraftName] = useState('')
  const [draftDesc, setDraftDesc] = useState('')
  const [editingMeta, setEditingMeta] = useState(false)
  const [saving, setSaving] = useState(false)
  const [validation, setValidation] = useState<ValidateResult | null>(null)
  const [validating, setValidating] = useState(false)
  const [running, setRunning] = useState(false)

  // 运行
  const [runs, setRuns] = useState<StrategyRunSummary[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [runDetail, setRunDetail] = useState<StrategyRunDetail | null>(null)
  const [runDetailLoading, setRunDetailLoading] = useState(false)

  // 版本
  const [versions, setVersions] = useState<VersionSummary[] | null>(null)
  const [saveVersionRunId, setSaveVersionRunId] = useState<string | null>(null)
  const [versionName, setVersionName] = useState('')
  const [renameTarget, setRenameTarget] = useState<VersionSummary | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteVersionTarget, setDeleteVersionTarget] = useState<VersionSummary | null>(null)
  const startedRef = useRef<number | null>(null)
  const [snapshotVersion, setSnapshotVersion] = useState<VersionSummary | null>(null)


  useEffect(() => {
    if (!id) return
    setError(null)
    setDetail(null)
    setValidation(null)
    api
      .get<StrategyDetail>(`/strategy/${id}`)
      .then((d) => {
        setDetail(d)
        setDraftCode(d.code)
        setDraftParams({ ...DEFAULT_PARAMS, ...d.parameters.backtest })
        setDraftName(d.name)
        setDraftDesc(d.description)
        useApp.getState().setActiveStrategy(d.id)
      })
      .catch(setError)
    api
      .get<Page<StrategyRunSummary>>(`/strategy/runs/${id}`, { offset: 0, limit: 50 })
      .then((p) => {
        setRuns(p.items)
        setSelectedRunId(p.items[0]?.id ?? null)
      })
      .catch(() => setRuns([]))
    api.get<Page<VersionSummary>>(`/strategy/${id}/versions`).then((p) => setVersions(p.items)).catch(() => setVersions([]))
  }, [id, reloadKey])

  const loadRunDetail = useCallback(async (runId: string, quiet = false) => {
    if (!quiet) setRunDetailLoading(true)
    try {
      const d = await api.get<StrategyRunDetail>(`/strategy-runs/${runId}`)
      setRunDetail(d)
    } catch (e) {
      if (!quiet) setError(e)
    } finally {
      setRunDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (selectedRunId) {
      void loadRunDetail(selectedRunId)
    } else {
      setRunDetail(null)
    }
  }, [selectedRunId, loadRunDetail])

  const onTerminal = useCallback(() => {
    if (!id) return
    api
      .get<Page<StrategyRunSummary>>(`/strategy/runs/${id}`, { offset: 0, limit: 50 })
      .then((p) => {
        setRuns(p.items)
        setSelectedRunId((cur) => cur ?? p.items[0]?.id ?? null)
      })
      .catch(() => undefined)
    if (selectedRunId) setTimeout(() => void loadRunDetail(selectedRunId, true), 600)
  }, [id, selectedRunId, loadRunDetail])

  const activeRun = runs.find((r) => r.id === selectedRunId)
  const streaming = activeRun ? isActiveStatus(activeRun.status) : false
  const progress = useRunStream(streaming ? selectedRunId : null, (rid) => `/pandaApi/agent_quant/api/strategy-runs/${rid}/stream`, onTerminal)

  const dirty = useMemo(
    () => !!detail && (draftCode !== detail.code || JSON.stringify(draftParams) !== JSON.stringify({ ...DEFAULT_PARAMS, ...detail.parameters.backtest })),
    [detail, draftCode, draftParams],
  )

  const validate = async () => {
    if (!detail) return
    setValidating(true)
    try {
      const res = await api.post<ValidateResult>('/strategy/validate-code', {
        code: draftCode,
        market: detail.market,
        reference_market: detail.reference_market,
        scope: 'full',
      })
      setValidation(res)
      if (res.ok) toast.success('代码校验通过')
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
      const updated = await api.patch<StrategyDetail>(`/strategy/${detail.id}`, {
        code: draftCode !== detail.code ? draftCode : undefined,
        parameters: { backtest: draftParams, strategy: detail.parameters.strategy },
        revision: detail.revision,
      })
      setDetail({ ...updated })
      setValidation(null)
      toast.success('已保存')
    } catch (e) {
      const msg = (e as Error).message
      if (msg.includes('冲突') || (e as { code?: number }).code === 40901) {
        toast.error('保存冲突：策略已被其他窗口修改，正在重新加载最新版本', true)
        setReloadKey((k) => k + 1)
      } else {
        toast.error(msg)
      }
    } finally {
      setSaving(false)
    }
  }

  const runBacktest = async () => {
    if (!detail) return
    setRunning(true)
    startedRef.current = Date.now()
    try {
      const res = await api.post<{ run_id: string }>(`/strategy/run-backtest/${detail.id}`, {
        backtest: { ...draftParams },
      }, {
        idempotencyKey: crypto.randomUUID(),
      })
      toast.success('回测任务已提交')
      setSelectedRunId(res.run_id)
      setRuns((prev) => [
        {
          id: res.run_id,
          strategy_id: detail.id,
          market: detail.market,
          status: 'queued',
          event_seq: 0,
          cancel_requested: false,
          params: draftParams as BacktestParams,
          progress: null,
          metrics: null,
          performance_preview: null,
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

  const cancelRun = async () => {
    if (!selectedRunId) return
    try {
      await api.post(`/strategy-runs/${selectedRunId}/cancel`)
      toast.info('已请求取消该次运行')
      setTimeout(() => void loadRunDetail(selectedRunId, true), 800)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const aiAction = async (kind: 'ai-optimize' | 'ai-repair') => {
    if (!detail) return
    if (kind === 'ai-repair' && dirty) {
      toast.error('使用 AI 修复前请先保存当前修改')
      return
    }
    try {
      const res = await api.post<{ conversation_id: string; run_id: string }>(`/strategy/${detail.id}/${kind}`)
      useApp.getState().setActiveConversation(res.conversation_id)
      navigate('/')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const saveVersion = async () => {
    if (!detail || !saveVersionRunId || !versionName.trim()) return
    try {
      await api.post(`/strategy/${detail.id}/versions`, { run_id: saveVersionRunId, name: versionName.trim() })
      toast.success('版本已保存，可用于仿真盘绑定')
      setSaveVersionRunId(null)
      setVersionName('')
      api.get<Page<VersionSummary>>(`/strategy/${detail.id}/versions`).then((p) => setVersions(p.items)).catch(() => undefined)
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
  if (!detail) {
    return <LoadingPane className="h-full" />
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,44fr)_minmax(0,56fr)]">
      {/* ============ 左：编辑与参数 ============ */}
      <div className="min-h-0 overflow-y-auto border-r border-line p-5">
        <div className="flex items-center justify-between">
          <Link to="/strategies" className="inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
            <ArrowLeft size={14} /> 返回策略库
          </Link>
          <MarketBadge market={detail.market} referenceMarket={detail.reference_market} />
        </div>

        {/* 名称/描述内联编辑 */}
        <div className="mt-3">
          {editingMeta ? (
            <div className="grid gap-2.5 rounded-xl border border-accent/40 bg-surface-2 p-3">
              <Field label="名称">
                <Input value={draftName} onChange={(e) => setDraftName(e.target.value)} />
              </Field>
              <Field label="描述">
                <Textarea rows={2} value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => { setEditingMeta(false); setDraftName(detail.name); setDraftDesc(detail.description) }}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  disabled={!draftName.trim()}
                  onClick={async () => {
                    try {
                      await api.patch(`/strategy/${detail.id}`, { name: draftName.trim(), description: draftDesc.trim(), revision: detail.revision })
                      setDetail({ ...detail, name: draftName.trim(), description: draftDesc.trim(), revision: detail.revision + 1 })
                      setEditingMeta(false)
                      toast.success('已更新')
                    } catch (e) {
                      toast.error((e as Error).message)
                    }
                  }}
                >
                  保存
                </Button>
              </div>
            </div>
          ) : (
            <div className="group flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h1 className="truncate text-[19px] font-bold tracking-tight text-ink">{draftName}</h1>
                <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{draftDesc || '暂无描述'}</p>
              </div>
              <Button variant="ghost" size="iconSm" aria-label="编辑名称与描述" className="opacity-0 group-hover:opacity-100" onClick={() => setEditingMeta(true)}>
                <Pencil />
              </Button>
            </div>
          )}
        </div>

        <Tabs defaultValue="params" className="mt-4">
          <TabsList>
            <TabsTrigger value="params">参数设置</TabsTrigger>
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
              <Field label="初始资金（元）">
                <Input type="number" min={1} value={Number(draftParams.init_balance ?? 0)} onChange={(e) => setDraftParams({ ...draftParams, init_balance: Number(e.target.value) })} />
              </Field>
              <Field label="基准">
                <Select value={String(draftParams.standard_symbol ?? 'SH000001')} onChange={(e) => setDraftParams({ ...draftParams, standard_symbol: e.target.value })}>
                  <option value="SH000001">上证指数</option>
                  <option value="">无基准</option>
                </Select>
              </Field>
              <Field label="频率">
                <Select value={String(draftParams.frequency ?? '1d')} onChange={(e) => setDraftParams({ ...draftParams, frequency: e.target.value })}>
                  <option value="1d">日频</option>
                </Select>
              </Field>
              <Field label="滑点">
                <Input type="number" step="0.0005" min={0} value={Number(draftParams.slippage ?? 0)} onChange={(e) => setDraftParams({ ...draftParams, slippage: Number(e.target.value) })} />
              </Field>
              <Field label="手续费倍率">
                <Input type="number" step="0.1" min={0} value={Number(draftParams.commission_rate ?? 1)} onChange={(e) => setDraftParams({ ...draftParams, commission_rate: Number(e.target.value) })} />
              </Field>
              {detail.market === 'futures' && (
                <Field label="保证金倍率">
                  <Input type="number" step="0.1" min={0} value={Number(draftParams.margin_rate ?? 1)} onChange={(e) => setDraftParams({ ...draftParams, margin_rate: Number(e.target.value) })} />
                </Field>
              )}
            </div>

            {/* 策略内参数（STRATEGY_PARAMS） */}
            {detail.parameters.strategy && Object.keys(detail.parameters.strategy).length > 0 && (
              <div className="mt-3 rounded-xl border border-line bg-surface-2 p-3">
                <p className="pb-1.5 text-xs font-medium text-muted">策略参数（代码内 STRATEGY_PARAMS，运行后由调优修改）</p>
                <pre className="overflow-auto font-mono text-xs leading-relaxed text-ink">{JSON.stringify(detail.parameters.strategy, null, 2)}</pre>
              </div>
            )}

            {/* 代码编辑器 */}
            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between">
                <p className="text-xs font-medium text-muted">策略代码（Python 子集，需定义 initialize / handle_bar）</p>
                {dirty && <Badge variant="warn">有未保存修改</Badge>}
              </div>
              <CodeEditor
                value={draftCode}
                onChange={setDraftCode}
                errors={validation && !validation.ok ? validation.errors : undefined}
                validating={validating}
                minHeight={280}
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="mr-1">
                {validation ? (
                  <Badge variant={validation.ok ? 'good' : 'bad'}>{validation.ok ? '校验通过' : '校验未通过'}</Badge>
                ) : (
                  <Badge variant={dirty ? 'warn' : 'neutral'}>{dirty ? '未保存草稿' : '当前已保存'}</Badge>
                )}
              </span>
              <Button variant="outline" onClick={() => void validate()} disabled={validating || !draftCode.trim()}>
                {validating && <Loader2 className="animate-spin" />}
                校验代码
              </Button>
              <Button variant="outline" onClick={() => void save()} disabled={!dirty || saving}>
                {saving ? <Loader2 className="animate-spin" /> : <Save />}
                保存
              </Button>
              <Button
                variant="default"
                onClick={() => void runBacktest()}
                disabled={running || validation?.ok === false || !draftCode.trim()}
                title={validation?.ok === false ? '代码校验未通过，不能运行回测' : '保存当前代码与参数快照并提交回测'}
              >
                {running ? <Loader2 className="animate-spin" /> : <Play />}
                运行回测
              </Button>
              <Button variant="ghost" onClick={() => void aiAction('ai-repair')} title="基于当前校验错误进入对话修复">
                <Bot /> AI 修复
              </Button>
              <Button variant="ghost" onClick={() => navigate(`/tuning?strategy=${detail.id}`)} title="在调优任务中比较候选参数">
                <SlidersHorizontal /> 参数调优
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="versions">
            {versions == null ? (
              <LoadingPane />
            ) : versions.length === 0 ? (
              <EmptyPane title="暂无保存版本" hint="在右侧成功运行上点击「保存版本」，版本可用于仿真盘绑定与回退" />
            ) : (
              <ul className="grid gap-2">
                {versions.map((v, i) => (
                  <li key={v.id} className="group flex items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5">
                    <span className="tnum grid size-8 shrink-0 place-items-center rounded-lg bg-accent-tint text-xs font-bold text-accent-strong">
                      v{v.version_number}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 truncate text-[13px] font-medium text-ink">
                        {v.name}
                        {i === 0 && <Badge variant="good">最新版本</Badge>}
                      </p>
                      <p className="text-[11px] text-muted">
                        {fmtDateTime(v.created_at)}
                        {v.run_id && ' · 关联运行'}
                      </p>
                    </div>
                    {v.run_id && (
                      <Button variant="ghost" size="xs" onClick={() => setSelectedRunId(v.run_id!)}>
                        查看运行
                      </Button>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="iconSm" aria-label={`版本 ${v.name} 操作`}>
                          ⋯
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setSnapshotVersion(v)}>
                          <Eye /> 查看快照
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => navigate(`/simulation?strategy=${detail.id}&version=${v.id}`)}>
                          <Play /> 创建仿真
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => { setRenameTarget(v); setRenameValue(v.name) }}>
                          <Pencil /> 重命名
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={async () => {
                            try {
                              await api.post(`/strategy/${detail.id}/versions/${v.id}/restore`)
                              toast.success(`已恢复到 v${v.version_number}，代码已写回草稿`)
                              setReloadKey((k) => k + 1)
                            } catch (e) {
                              toast.error((e as Error).message)
                            }
                          }}
                        >
                          <RefreshCw /> 恢复此版本
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-down" onSelect={() => setDeleteVersionTarget(v)}>
                          删除版本
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* ============ 右：运行与结果 ============ */}
      <div className="min-h-0 overflow-y-auto p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium text-muted">运行</span>
            <Select
              value={selectedRunId ?? ''}
              onChange={(e) => setSelectedRunId(e.target.value)}
              className="w-64"
              aria-label="选择历史运行"
              disabled={runs.length === 0}
            >
              {runs.length === 0 && <option value="">暂无运行</option>}
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {fmtDateTime(r.created_at)} · {STATUS_LABEL[r.status] ?? r.status}
                  {r.metrics?.total_return != null ? ` · ${fmtPctPlain(r.metrics.total_return)}` : ''}
                </option>
              ))}
            </Select>
            {activeRun && <StatusBadge status={activeRun.status} />}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={!selectedRunId} onClick={() => selectedRunId && void loadRunDetail(selectedRunId)}>
              <RefreshCw /> 刷新
            </Button>
            {streaming ? (
              <Button variant="danger" size="sm" onClick={() => void cancelRun()}>
                取消运行
              </Button>
            ) : (
              <Button variant="default" size="sm" onClick={() => void runBacktest()} disabled={validation?.ok === false}>
                <Play /> 重新运行
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => void aiAction('ai-optimize')}>
              <Sparkles /> AI 优化
            </Button>
          </div>
        </div>


        {runDetailLoading && !runDetail ? (
          <LoadingPane className="py-20" label="加载运行结果…" />
        ) : !runDetail && !activeRun ? (
          <EmptyPane
            className="py-20"
            title="还没有运行结果"
            hint="在左侧通过代码校验后点击「运行回测」；结果将绑定当次代码与参数快照"
          />
        ) : activeRun ? (
          <>
            {/* P0：快照来源提示 */}
            {runDetail && (
              <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface-2 px-3.5 py-2 text-xs text-muted">
                <span className="tnum">
                  运行于 {fmtDateTime(runDetail.created_at)}
                  {runDetail.finished_at ? ` · 耗时 ${fmtDuration(new Date(runDetail.finished_at).getTime() - new Date(runDetail.created_at).getTime())}` : ''}
                </span>
                {dirty && <Badge variant="warn">当前结果来自历史快照，与未保存的编辑无关</Badge>}
                {dirty && (
                  <span className="rounded bg-warn-bg px-2 py-0.5 text-warn">「重新运行」将使用草稿参数生成新快照</span>
                )}
              </div>
            )}
            <RunReport
              title={detail.name}
              summary={activeRun}
              detail={runDetail}
              detailLoading={runDetailLoading}
              progress={progress}
              onRerun={() => void runBacktest()}
              onCancel={() => void cancelRun()}
            />
            {runDetail?.status === 'succeeded' && (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-line bg-surface-2 px-3.5 py-3">
                <span className="mr-auto text-xs text-muted">基于本次成功运行保存版本，可用于仿真盘绑定</span>
                <Button variant="secondary" size="sm" onClick={() => setSaveVersionRunId(runDetail.id)}>
                  <Check /> 保存版本
                </Button>
              </div>
            )}
          </>
        ) : (
          <LoadingPane className="py-20" />
        )}
      </div>

      {/* 版本快照 dialog */}
      <VersionSnapshotDialog version={snapshotVersion} onClose={() => setSnapshotVersion(null)} />

      {/* 保存版本 dialog */}
      <Dialog open={!!saveVersionRunId} onOpenChange={(v) => !v && setSaveVersionRunId(null)}>
        <DialogContent className="w-[min(24rem,calc(100vw-2rem))]">
          <DialogHeader>
            <DialogTitle>保存版本</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <Field label="版本名称" hint="保存当次成功运行的代码与参数快照；版本可绑定仿真盘">
              <Input value={versionName} onChange={(e) => setVersionName(e.target.value)} placeholder="例如：双均线-v1 基线" autoFocus />
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveVersionRunId(null)}>取消</Button>
            <Button variant="default" disabled={!versionName.trim()} onClick={() => void saveVersion()}>
              保存版本
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 版本重命名 */}
      <Dialog open={!!renameTarget} onOpenChange={(v) => !v && setRenameTarget(null)}>
        <DialogContent className="w-[min(24rem,calc(100vw-2rem))]">
          <DialogHeader>
            <DialogTitle>重命名版本</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <Field label="版本名称">
              <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>取消</Button>
            <Button
              variant="default"
              disabled={!renameValue.trim()}
              onClick={async () => {
                if (!renameTarget) return
                try {
                  await api.patch(`/strategy/${detail.id}/versions/${renameTarget.id}`, { name: renameValue.trim() })
                  setRenameTarget(null)
                  api.get<Page<VersionSummary>>(`/strategy/${detail.id}/versions`).then((p) => setVersions(p.items)).catch(() => undefined)
                  toast.success('已重命名')
                } catch (e) {
                  toast.error((e as Error).message)
                }
              }}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleteVersionTarget}
        onOpenChange={(v) => !v && setDeleteVersionTarget(null)}
        title="删除版本"
        description={<>将删除版本「{deleteVersionTarget?.name}」，绑定该版本的仿真账户将无法启动。此操作不可撤销。</>}
        confirmText="删除版本"
        danger
        onConfirm={async () => {
          if (!deleteVersionTarget) return
          try {
            await api.del(`/strategy/${detail.id}/versions/${deleteVersionTarget.id}`)
            setDeleteVersionTarget(null)
            api.get<Page<VersionSummary>>(`/strategy/${detail.id}/versions`).then((p) => setVersions(p.items)).catch(() => undefined)
            toast.success('版本已删除')
          } catch (e) {
            toast.error((e as Error).message)
          }
        }}
      />

    </div>
  )
}


function VersionSnapshotDialog({ version, onClose }: { version: VersionSummary | null; onClose: () => void }) {
  const [detail, setDetail] = useState<StrategyRunDetail | null>(null)
  useEffect(() => {
    setDetail(null)
    if (version?.run_id) {
      api.get<StrategyRunDetail>(`/strategy-runs/${version.run_id}`).then(setDetail).catch(() => setDetail(null))
    }
  }, [version])
  const pairs: [string, string][] = [
    ['版本', `v${version?.version_number ?? '—'} · ${version?.name ?? ''}`],
    ['保存时间', fmtDateTime(version?.created_at)],
    ['关联运行', version?.run_id ?? '—'],
  ]
  if (detail) {
    const vbp = ((detail.params as { backtest?: BacktestParams } | undefined)?.backtest
      ?? (detail.params as unknown as BacktestParams | undefined)) as BacktestParams
    pairs.push(
      ['开始日期', String(vbp.period_start ?? '—').slice(0, 10).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')],
      ['结束日期', String(vbp.period_end ?? '—').slice(0, 10).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')],
      ['初始资金', String(vbp.init_balance ?? '—')],
      ['基准', String(vbp.standard_symbol ?? '无') || '无'],
      ['频率', String(vbp.frequency ?? '1d')],
    )
  }
  return (
    <Dialog open={!!version} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[min(34rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>版本快照 · {version?.name}</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid max-h-[70dvh] gap-3 overflow-y-auto">
          <Table>
            <thead>
              <tr>
                <Th>字段</Th>
                <Th>快照</Th>
              </tr>
            </thead>
            <tbody>
              {pairs.map(([k, v]) => (
                <Tr key={k}>
                  <Td className="text-muted">{k}</Td>
                  <Td className="tnum">{v}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          {detail?.code && (
            <details className="rounded-xl border border-line bg-surface-2 px-3 py-2" open>
              <summary className="cursor-pointer text-[13px] font-medium text-ink">代码快照</summary>
              <pre className="mt-2 max-h-56 overflow-auto font-mono text-xs leading-relaxed text-muted">{detail.code}</pre>
            </details>
          )}
          {!version?.run_id && <p className="text-xs text-muted">该版本未关联运行，仅保存名称与时间。</p>}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
