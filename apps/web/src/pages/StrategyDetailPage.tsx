import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { apiDownload, apiRequest, subscribeSSE } from '@/lib/api'
import { cn, fmtNum, fmtPct, fmtTime, highlightPython, signColor } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { DatePicker } from '@/components/ui/DatePicker'
import { Badge, Button, Card, EmptyState, Input, MarketBadge, Progress, StatusBadge } from '@/components/ui/primitives'
import { Dialog, DialogContent, SelectBox, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/overlays'
import { EquityChart, SymbolTradeChart } from '@/components/charts/Charts'
import type { StrategyDetail, StrategyRunDetail, StrategyRunSummary, StrategyVersion, ValidationResult } from '@/types/api'

export function StrategyDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { pushToast, setActiveConvId, fetchConversations, fetchGlobalStatus } = useAppStore()

  const [strat, setStrat] = useState<StrategyDetail | null>(null)
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [code, setCode] = useState('')
  const [btParams, setBtParams] = useState<Record<string, any>>({
    start_date: '2023-01-01',
    end_date: '2024-12-31',
    init_cash: 1000000,
    slippage: 0.001,
    commission_rate: 0.00025,
    margin_ratio: 1.0,
    frequency: '1d',
  })
  const [dirty, setDirty] = useState(false)
  const [validation, setValidation] = useState<ValidationResult | null>(null)

  const [versions, setVersions] = useState<StrategyVersion[]>([])
  const [runs, setRuns] = useState<StrategyRunSummary[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string>('')
  const [runDetail, setRunDetail] = useState<StrategyRunDetail | null>(null)
  const [runningRunId, setRunningRunId] = useState<string | null>(null)
  const [runProgress, setRunProgress] = useState<{ stage: string; percent: number; message?: string }>({ stage: '', percent: 0 })
  const sseCancelRef = useRef<(() => void) | null>(null)

  const [saveVerOpen, setSaveVerOpen] = useState(false)
  const [verName, setVerName] = useState('')
  const [aiSubmitting, setAiSubmitting] = useState<'ai-repair' | 'ai-optimize' | null>(null)
  const [symbolModal, setSymbolModal] = useState<{ symbol: string; name?: string; realized_pnl: number; fee: number; net_pnl: number } | null>(null)
  const [symbolBars, setSymbolBars] = useState<{ ts: string; c: number }[]>([])
  const [symbolBarsLoading, setSymbolBarsLoading] = useState(false)
  const [mobilePane, setMobilePane] = useState<'editor' | 'results'>('editor')

  const openSymbolModal = async (sp: { symbol: string; name?: string; realized_pnl: number; fee: number; net_pnl: number }) => {
    setSymbolModal(sp)
    setSymbolBars([])
    setSymbolBarsLoading(true)
    try {
      const m = strat?.market === 'futures' ? 'futures' : 'stock'
      const res = await apiRequest<{ bars: { ts: string; c: number }[] }>(
        `/market/klines?market=${m}&symbol=${encodeURIComponent(sp.symbol)}&period=1d&limit=250`
      )
      setSymbolBars(res.bars || [])
    } catch {
      setSymbolBars([])
    } finally {
      setSymbolBarsLoading(false)
    }
  }

  const loadRunDetail = useCallback(async (rid: string) => {
    if (!rid) {
      setRunDetail(null)
      return
    }
    try {
      const detail = await apiRequest<StrategyRunDetail>(`/strategy-runs/${rid}`)
      setRunDetail(detail)
    } catch {}
  }, [])

  const loadAll = useCallback(async () => {
    if (!id) return
    try {
      const [s, vers, runPage] = await Promise.all([
        apiRequest<StrategyDetail>(`/strategy/${id}`),
        apiRequest<{ items: StrategyVersion[] } | StrategyVersion[]>(`/strategy/${id}/versions`).catch(() => []),
        apiRequest<{ items: StrategyRunSummary[] }>(`/strategy/runs/${id}?limit=30`).catch(() => ({ items: [] })),
      ])
      setStrat(s)
      setName(s.name)
      setDesc(s.description || '')
      setCode(s.code || '')
      setBtParams((prev) => ({ ...prev, ...(s.parameters?.backtest || {}) }))
      setDirty(false)
      const vList = Array.isArray(vers) ? vers : vers.items || []
      setVersions(vList)
      const rList = runPage.items || []
      setRuns(rList)
      if (rList[0]) {
        setSelectedRunId(rList[0].id)
        loadRunDetail(rList[0].id)
      }
    } catch (err: any) {
      pushToast({ title: '加载策略失败', description: err.message, variant: 'error' })
    }
  }, [id, loadRunDetail, pushToast])

  useEffect(() => {
    loadAll()
    return () => sseCancelRef.current?.()
  }, [loadAll])

  const handleSave = async () => {
    if (!strat) return
    try {
      const updated = await apiRequest<{ revision: number; updated_at?: string }>(`/strategy/${strat.id}`, {
        method: 'PATCH',
        body: {
          name: name.trim() || strat.name,
          description: desc.trim(),
          code,
          parameters: { ...(strat.parameters || {}), backtest: btParams },
          revision: strat.revision,
        },
      })
      setStrat((prev) =>
        prev
          ? {
              ...prev,
              ...updated,
              name: name.trim() || prev.name,
              description: desc.trim(),
              code,
              parameters: { ...(prev.parameters || {}), backtest: btParams },
            }
          : prev
      )
      setDirty(false)
      pushToast({ title: '策略草稿已保存', description: `当前修订 Rev.${updated.revision}`, variant: 'success' })
    } catch (err: any) {
      pushToast({ title: '保存失败', description: err.message, variant: 'error' })
    }
  }

  const handleValidate = async () => {
    if (!strat) return
    try {
      const res = await apiRequest<ValidationResult>('/strategy/validate-code', {
        method: 'POST',
        body: { code, market: strat.market, reference_market: strat.reference_market, scope: 'full' },
      })
      setValidation(res)
      pushToast({
        title: res.ok ? '代码质量校验通过' : '代码校验未通过',
        description: res.ok ? '无语法与安全白名单错误，可以发起回测' : res.errors[0]?.message,
        variant: res.ok ? 'success' : 'error',
      })
    } catch (err: any) {
      pushToast({ title: '校验请求失败', description: err.message, variant: 'error' })
    }
  }

  const handleRunBacktest = async () => {
    if (!strat) return
    if (dirty) {
      await handleSave()
    }
    try {
      const res = await apiRequest<{ run_id: string }>(`/strategy/run-backtest/${strat.id}`, {
        method: 'POST',
        idempotencyKey: `bt-${strat.id}-${Date.now()}`,
        body: { backtest: btParams },
      })
      const rid = res.run_id
      setRunningRunId(rid)
      setSelectedRunId(rid)
      setMobilePane('results')
      setRunProgress({ stage: 'queued', percent: 8, message: '回测任务已提交至执行引擎...' })

      sseCancelRef.current?.()
      sseCancelRef.current = subscribeSSE(
        `/strategy-runs/${rid}/stream`,
        (_ev, data) => {
          if (data?.percent !== undefined) {
            setRunProgress({ stage: data.stage || 'running', percent: data.percent, message: data.message })
          }
          if (data?.status === 'succeeded' || data?.status === 'failed' || data?.status === 'cancelled' || data?.percent >= 100) {
            setRunningRunId(null)
            sseCancelRef.current?.()
            loadAll()
            loadRunDetail(rid)
            fetchGlobalStatus()
          }
        },
        () => {
          setRunningRunId(null)
          loadAll()
          loadRunDetail(rid)
        }
      )
    } catch (err: any) {
      pushToast({ title: '发起回测失败', description: err.message, variant: 'error' })
    }
  }

  const handleCancelRun = async () => {
    if (!runningRunId) return
    try {
      await apiRequest(`/strategy-runs/${runningRunId}/cancel`, { method: 'POST' })
      sseCancelRef.current?.()
      setRunningRunId(null)
      pushToast({ title: '已请求取消本次回测', variant: 'warning' })
      loadAll()
    } catch (err: any) {
      pushToast({ title: '取消失败', description: err.message, variant: 'error' })
    }
  }

  const handleSaveVersion = async () => {
    if (!strat) return
    try {
      await apiRequest(`/strategy/${strat.id}/versions`, {
        method: 'POST',
        body: { run_id: selectedRunId || undefined, name: verName.trim() || `v${versions.length + 1}.0` },
      })
      setSaveVerOpen(false)
      setVerName('')
      pushToast({ title: '正式版本已保存', description: '可在仿真盘中绑定此版本', variant: 'success' })
      loadAll()
    } catch (err: any) {
      pushToast({ title: '保存版本失败', description: err.message, variant: 'error' })
    }
  }

  const handleAiAction = async (kind: 'ai-repair' | 'ai-optimize') => {
    if (!strat || aiSubmitting) return
    setAiSubmitting(kind)
    try {
      const res = await apiRequest<{ conversation_id: string; run_id: string }>(`/strategy/${strat.id}/${kind}`, {
        method: 'POST',
        body: { code, errors: validation?.errors || undefined },
      })
      await fetchConversations()
      setActiveConvId(res.conversation_id)
      pushToast({
        title: kind === 'ai-repair' ? '已启动 AI 策略修复' : '已启动 AI 策略优化',
        description: '正在工作台生成代码修改方案，批准审批后自动写回策略草稿',
        variant: 'success',
      })
      navigate('/')
    } catch (err: any) {
      pushToast({ title: '发起 AI 对话失败', description: err.message, variant: 'error' })
    } finally {
      setAiSubmitting(null)
    }
  }

  if (!strat) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">正在加载策略工作台...</div>
    )
  }

  const lines = Math.max(12, code.split('\n').length)
  const m = runDetail?.metrics

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      {/* Top Action Header */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 border-b border-border bg-card px-3.5 py-2.5 sm:px-6 sm:py-3 shrink-0">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
          <Button variant="ghost" size="sm" onClick={() => navigate('/strategies')} className="shrink-0">
            <Icon name="arrowLeft" size={14} /> <span className="hidden sm:inline">策略库</span>
          </Button>
          <span className="text-muted-foreground hidden sm:inline">/</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <input
                value={name}
                onChange={(e) => { setName(e.target.value); setDirty(true) }}
                className="text-sm sm:text-base font-semibold bg-transparent border border-transparent hover:border-border focus:border-primary rounded px-1.5 -ml-1.5 outline-none min-w-[120px] sm:min-w-[200px] max-w-full"
              />
              <MarketBadge market={strat.market} refMarket={strat.reference_market} />
              <Badge variant="neutral" className="font-mono">Rev.{strat.revision}</Badge>
              {dirty ? <Badge variant="warn">未保存修改</Badge> : <Badge variant="ok">草稿已保存</Badge>}
            </div>
            <input
              value={desc}
              onChange={(e) => { setDesc(e.target.value); setDirty(true) }}
              className="text-xs text-muted-foreground bg-transparent border border-transparent hover:border-border focus:border-primary rounded px-1.5 -ml-1.5 outline-none w-full mt-0.5"
              placeholder="点击补充策略说明..."
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap w-full sm:w-auto justify-end">
          <Button variant="secondary" size="sm" disabled={!!aiSubmitting} onClick={() => handleAiAction('ai-repair')}>
            <Icon name="sparkles" size={13} /> {aiSubmitting === 'ai-repair' ? '启动修复中...' : 'AI 修复'}
          </Button>
          <Button variant="secondary" size="sm" disabled={!!aiSubmitting} onClick={() => handleAiAction('ai-optimize')}>
            <Icon name="sparkles" size={13} /> {aiSubmitting === 'ai-optimize' ? '启动优化中...' : 'AI 优化'}
          </Button>
          <Button variant="secondary" size="sm" disabled={!dirty} onClick={handleSave}>
            <Icon name="save" size={13} /> 保存草稿
          </Button>
          {runningRunId ? (
            <Button variant="destructive-soft" size="sm" onClick={handleCancelRun}>
              <Icon name="square" size={12} /> 停止本次回测
            </Button>
          ) : (
            <Button size="sm" onClick={handleRunBacktest}>
              <Icon name="play" size={13} /> 运行回测
            </Button>
          )}
        </div>
      </header>

      {/* Mobile / Narrow-Tablet Pane Switcher (< 1024px) */}
      <div className="lg:hidden flex items-center gap-1 border-b border-border bg-card-subtle px-3.5 py-2 shrink-0">
        <div className="inline-flex w-full rounded-lg bg-muted p-0.5 border border-border">
          <button
            type="button"
            onClick={() => setMobilePane('editor')}
            className={cn(
              'flex-1 h-7.5 px-3 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer',
              mobilePane === 'editor' ? 'bg-card text-foreground shadow-2xs font-semibold' : 'text-muted-foreground'
            )}
          >
            <Icon name="code" size={13} />
            <span>参数与代码</span>
            {dirty && <span className="h-1.5 w-1.5 rounded-full bg-warn" />}
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('results')}
            className={cn(
              'flex-1 h-7.5 px-3 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer',
              mobilePane === 'results' ? 'bg-card text-foreground shadow-2xs font-semibold' : 'text-muted-foreground'
            )}
          >
            <Icon name="barChart" size={13} />
            <span>回测报告</span>
            {runningRunId ? (
              <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-mono text-primary">
                {runProgress.percent}%
              </span>
            ) : runDetail?.status ? (
              <span className={cn('h-1.5 w-1.5 rounded-full', runDetail.status === 'succeeded' ? 'bg-ok' : 'bg-warn')} />
            ) : null}
          </button>
        </div>
      </div>

      {/* Split Workspace */}
      <div className="flex flex-1 min-h-0 overflow-hidden flex-col lg:flex-row">
        {/* LEFT: Params, Code Editor & Versions */}
        <section
          className={cn(
            'w-full lg:w-[45%] lg:min-w-[400px] lg:border-r border-border overflow-y-auto p-3.5 sm:p-5 flex-col gap-4 bg-background flex-1 lg:flex-none',
            mobilePane === 'editor' ? 'flex' : 'hidden lg:flex'
          )}
        >
          <Tabs defaultValue="editor" className="flex flex-col gap-4">
            <TabsList variant="segmented" className="self-start">
              <TabsTrigger variant="segmented" value="editor">参数与代码</TabsTrigger>
              <TabsTrigger variant="segmented" value="versions">历史版本 ({versions.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="editor" className="flex flex-col gap-4 mt-0">
              {/* Backtest Params */}
              <Card className="p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-semibold flex items-center gap-1.5">
                    <Icon name="sliders" size={14} /> 回测与市场参数
                  </h3>
                  <span className="text-[11px] text-muted-foreground">发起回测时自动锁定快照</span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">开始日期</label>
                    <DatePicker
                      value={btParams.start_date || '2023-01-01'}
                      maxDate={btParams.end_date || undefined}
                      onChange={(v) => { setBtParams({ ...btParams, start_date: v }); setDirty(true) }}
                      className="h-7.5"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">结束日期</label>
                    <DatePicker
                      value={btParams.end_date || '2024-12-31'}
                      minDate={btParams.start_date || undefined}
                      onChange={(v) => { setBtParams({ ...btParams, end_date: v }); setDirty(true) }}
                      className="h-7.5"
                    />
                  </div>
                  <div className="col-span-2 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    <div className="col-span-2 sm:col-span-1">
                      <label className="text-[0.6875rem] text-muted-foreground block mb-1 whitespace-nowrap">初始资金 (元)</label>
                      <Input
                        type="number"
                        value={btParams.init_cash ?? 1000000}
                        onChange={(e) => { setBtParams({ ...btParams, init_cash: Number(e.target.value) }); setDirty(true) }}
                        className="h-7.5 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="text-[0.6875rem] text-muted-foreground block mb-1 whitespace-nowrap">滑点率</label>
                      <Input
                        type="number"
                        step="0.0005"
                        value={btParams.slippage ?? 0.001}
                        onChange={(e) => { setBtParams({ ...btParams, slippage: Number(e.target.value) }); setDirty(true) }}
                        className="h-7.5 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="text-[0.6875rem] text-muted-foreground block mb-1 whitespace-nowrap">手续费率</label>
                      <Input
                        type="number"
                        step="0.0001"
                        value={btParams.commission_rate ?? 0.00025}
                        onChange={(e) => { setBtParams({ ...btParams, commission_rate: Number(e.target.value) }); setDirty(true) }}
                        className="h-7.5 font-mono text-xs"
                      />
                    </div>
                  </div>
                </div>
              </Card>

              {/* Python Syntax-Highlighted Code Editor */}
              <Card className="p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold flex items-center gap-1.5">
                    <Icon name="code" size={14} /> 策略代码 (Python)
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <Button variant="secondary" size="xs" onClick={handleValidate}>
                      <Icon name="checkCircle" size={12} /> 立即校验
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        navigator.clipboard?.writeText(code).catch(() => {})
                        pushToast({ title: '代码已复制', variant: 'success' })
                      }}
                    >
                      <Icon name="copy" size={12} /> 复制
                    </Button>
                  </div>
                </div>

                {validation && (
                  <div
                    className={cn(
                      'rounded-lg border px-3 py-2 text-xs flex items-start gap-2',
                      validation.ok
                        ? 'border-ok/25 bg-ok-soft text-ok'
                        : 'border-err/25 bg-err-soft text-err'
                    )}
                  >
                    <Icon name={validation.ok ? 'checkCircle' : 'alertCircle'} size={14} className="mt-0.5" />
                    <div>
                      {validation.ok
                        ? 'AST 语法与安全沙箱白名单校验通过'
                        : validation.errors.map((e, i) => <div key={i}>{e.line ? `Line ${e.line}: ` : ''}{e.message}</div>)}
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-border bg-[var(--code-bg)] overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-1.5 bg-[var(--code-gutter)] border-b border-border text-[11px] font-mono text-muted-foreground">
                    <span>strategy.py</span>
                    <span>QuantAstral Sandbox Python</span>
                  </div>
                  <div className="flex relative min-h-[280px] max-h-[440px] overflow-auto font-mono text-xs leading-[1.62]">
                    <pre className="py-3 px-2.5 bg-[var(--code-gutter)] border-r border-border text-muted-foreground/70 text-right select-none min-w-[38px]">
                      {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
                    </pre>
                    <div className="relative flex-1 min-w-0">
                      <pre
                        className="m-0 py-3 px-3.5 whitespace-pre pointer-events-none"
                        dangerouslySetInnerHTML={{ __html: highlightPython(code) + '\n' }}
                      />
                      <textarea
                        value={code}
                        onChange={(e) => { setCode(e.target.value); setDirty(true) }}
                        spellCheck={false}
                        className="absolute inset-0 w-full h-full m-0 py-3 px-3.5 border-none bg-transparent text-transparent caret-primary font-mono text-xs leading-[1.62] whitespace-pre resize-none outline-none shadow-none overflow-hidden"
                      />
                    </div>
                  </div>
                </div>
              </Card>
            </TabsContent>

            <TabsContent value="versions" className="mt-0">
              <Card className="p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-semibold">已保存版本历史</h3>
                  <Button variant="soft" size="xs" onClick={() => setSaveVerOpen(true)}>
                    <Icon name="gitBranch" size={12} /> 保存新版本
                  </Button>
                </div>
                {versions.length === 0 ? (
                  <EmptyState title="暂无已保存版本" description="保存正式版本后可用于回退或绑定仿真盘。" />
                ) : (
                  <div className="flex flex-col gap-2">
                    {versions.map((v) => (
                      <div key={v.id} className="rounded-xl border border-border bg-card-subtle p-3 flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold font-mono">
                            v{v.version_number} · {v.name}
                          </div>
                          <div className="text-[11px] text-muted-foreground font-mono mt-0.5">{fmtTime(v.created_at)}</div>
                        </div>
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={async () => {
                            await apiRequest(`/strategy/${strat.id}/versions/${v.id}/restore`, { method: 'POST' })
                            pushToast({ title: `已恢复至版本 ${v.name}`, variant: 'success' })
                            loadAll()
                          }}
                        >
                          恢复此版本
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </TabsContent>
          </Tabs>
        </section>

        {/* RIGHT: Backtest Results & Snapshot */}
        <section
          className={cn(
            'flex-1 min-w-0 overflow-y-auto p-3.5 sm:p-5 flex-col gap-4 bg-card-subtle',
            mobilePane === 'results' ? 'flex' : 'hidden lg:flex'
          )}
        >
          {/* Snapshot Bar */}
          <Card className="p-3.5 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
                <span className="text-xs font-semibold whitespace-nowrap">运行快照</span>
                {runs.length > 0 ? (
                  <SelectBox
                    value={selectedRunId}
                    onValueChange={(val) => {
                      setSelectedRunId(val)
                      loadRunDetail(val)
                    }}
                    options={runs.map((r) => ({
                      value: r.id,
                      label: `${r.id.slice(0, 12)} · ${fmtTime(r.created_at)}`,
                    }))}
                    className="h-7.5 font-mono min-w-0 w-full sm:w-auto sm:min-w-[210px]"
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">暂无历史运行</span>
                )}
                {runDetail && <StatusBadge status={runDetail.status} />}
                {runDetail?.data_version && (
                  <Badge variant={runDetail.data_version.includes('AKSHARE') ? 'ok' : 'brass'}>
                    {runDetail.data_version}
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {runDetail?.status === 'succeeded' && (
                  <>
                    <Button variant="secondary" size="xs" onClick={() => setSaveVerOpen(true)}>
                      <Icon name="gitBranch" size={12} /> 保存版本
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => apiDownload(`/strategy-runs/${runDetail.id}/trades.csv`, `${strat.name}_trades.csv`).catch((e) => pushToast({ title: '导出失败', description: e.message, variant: 'error' }))}
                    >
                      <Icon name="download" size={12} /> 交易 CSV
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => apiDownload(`/strategy-runs/${runDetail.id}/report.pdf`, `${strat.name}_report.pdf`).catch((e) => pushToast({ title: '导出失败', description: e.message, variant: 'error' }))}
                    >
                      <Icon name="fileText" size={12} /> PDF 报告
                    </Button>
                  </>
                )}
              </div>
            </div>

            {dirty && runDetail && (
              <div className="rounded-lg border border-warn/35 bg-warn-soft px-3 py-2 text-xs text-warn flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Icon name="alertTriangle" size={14} className="shrink-0" />
                  <span>
                    <strong>草稿未保存</strong>：右侧结果来自历史运行快照（{runDetail.id.slice(0, 12)}），不代表当前编辑器草稿。
                  </span>
                </div>
                <Button variant="secondary" size="xs" onClick={handleSave} className="shrink-0">
                  立即保存
                </Button>
              </div>
            )}

            {runningRunId && (
              <div className="rounded-lg border border-primary/25 bg-accent px-3 py-2 flex flex-col gap-1.5">
                <div className="flex justify-between text-xs text-primary font-medium">
                  <span>{runProgress.message || `回测执行中 (${runProgress.stage})...`}</span>
                  <span className="font-mono">{runProgress.percent}%</span>
                </div>
                <Progress value={runProgress.percent} />
              </div>
            )}
          </Card>

          {!runDetail ? (
            <Card>
              <EmptyState
                icon={<Icon name="play" size={20} />}
                title="尚无历史回测记录"
                description="确认左侧代码通过校验后，点击顶部「运行回测」即可接入 akshare / 合成行情执行真实沙箱回测。"
              />
            </Card>
          ) : runDetail.status !== 'succeeded' ? (
            <Card className="p-4 flex flex-col gap-3">
              <div
                className={cn(
                  'rounded-lg border p-3 text-xs',
                  runDetail.status === 'cancelled'
                    ? 'border-warn/25 bg-warn-soft text-warn'
                    : 'border-err/25 bg-err-soft text-err'
                )}
              >
                {runDetail.status === 'cancelled' ? '本次回测已取消，缺失指标统一显示为「—」。' : `回测执行失败：${runDetail.error || '请检查下方日志'}`}
              </div>
              {runDetail.log && runDetail.log.length > 0 && (
                <div className="rounded-lg border border-border bg-card-subtle divide-y divide-border font-mono text-[11.5px]">
                  {runDetail.log.map((l, i) => (
                    <div key={i} className="px-3 py-1.5 flex gap-3">
                      <span className="text-muted-foreground shrink-0">{l.ts}</span>
                      <span>{l.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ) : (
            <Tabs defaultValue="overview" className="flex flex-col gap-4">
              <TabsList className="bg-card px-3 rounded-xl border border-border">
                <TabsTrigger value="overview">收益与指标</TabsTrigger>
                <TabsTrigger value="holdings">标的收益 ({runDetail.symbol_performance?.length || 0})</TabsTrigger>
                <TabsTrigger value="trades">交易明细 ({runDetail.trades?.length || 0})</TabsTrigger>
                <TabsTrigger value="logs">策略日志 ({runDetail.log?.length || 0})</TabsTrigger>
              </TabsList>

              <TabsContent value="overview" className="flex flex-col gap-4 mt-0">
                {/* 3x3 Balanced KPI Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {[
                    { l: '累计收益', v: fmtPct(m?.total_return, 2, true), c: signColor(m?.total_return) },
                    { l: '年化收益', v: fmtPct(m?.annual_return, 2, true), c: signColor(m?.annual_return) },
                    { l: '最大回撤', v: fmtPct(m?.max_drawdown, 2, true, false), c: 'text-neg' },
                    { l: '夏普比率', v: m?.sharpe != null ? m.sharpe.toFixed(2) : '—', c: '' },
                    { l: '交易笔数', v: m?.trade_count != null ? String(m.trade_count) : '—', c: '' },
                    { l: '期末权益', v: fmtNum(runDetail.account_summary?.final_equity, 0), c: '' },
                    { l: '基准收益', v: fmtPct(m?.benchmark_return, 2, true), c: 'text-muted-foreground' },
                    { l: '索提诺比率', v: m?.sortino != null ? m.sortino.toFixed(2) : '—', c: '' },
                    { l: '卡玛比率', v: m?.calmar != null ? m.calmar.toFixed(2) : '—', c: '' },
                  ].map((k) => (
                    <Card key={k.l} className="px-3.5 py-2.5 flex flex-col gap-0.5">
                      <span className="text-[11px] text-muted-foreground">{k.l}</span>
                      <span className={cn('font-mono tabular-nums text-[17px] font-semibold tracking-tight', k.c)}>{k.v}</span>
                    </Card>
                  ))}
                </div>

                {runDetail.equity && runDetail.equity.length > 0 && (
                  <Card className="p-4">
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="text-[13px] font-semibold">累计收益与基准对比</h4>
                      <span className="text-[11px] font-mono text-muted-foreground">{runDetail.data_version}</span>
                    </div>
                    <EquityChart data={runDetail.equity} height={240} />
                  </Card>
                )}
              </TabsContent>

              <TabsContent value="holdings" className="mt-0">
                <Card className="overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                          <th className="text-left px-4 py-2.5 font-medium">标的</th>
                          <th className="text-right px-3 py-2.5 font-medium">已实现盈亏</th>
                          <th className="text-right px-3 py-2.5 font-medium">手续费</th>
                          <th className="text-right px-4 py-2.5 font-medium">净盈亏</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border font-mono tabular-nums whitespace-nowrap">
                        {(runDetail.symbol_performance || []).map((sp, idx) => (
                          <tr
                            key={idx}
                            onClick={() => openSymbolModal(sp)}
                            className="hover:bg-accent/60 cursor-pointer transition-colors"
                            title="点击查看该标的区间走势与买卖点"
                          >
                            <td className="px-4 py-2.5 font-sans font-medium">
                              {sp.name || sp.symbol}{' '}
                              <span className="font-mono text-muted-foreground text-[11px]">{sp.symbol}</span>
                            </td>
                            <td className={cn('px-3 py-2.5 text-right', signColor(sp.realized_pnl))}>{fmtNum(sp.realized_pnl, 2, true)}</td>
                            <td className="px-3 py-2.5 text-right text-muted-foreground">{fmtNum(sp.fee, 2)}</td>
                            <td className={cn('px-4 py-2.5 text-right font-semibold', signColor(sp.net_pnl))}>{fmtNum(sp.net_pnl, 2, true)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </TabsContent>

              <TabsContent value="trades" className="mt-0">
                <Card className="overflow-hidden">
                  <div className="overflow-x-auto max-h-[420px]">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                          <th className="text-left px-3 py-2.5 font-medium">时间</th>
                          <th className="text-left px-3 py-2.5 font-medium">标的</th>
                          <th className="text-left px-3 py-2.5 font-medium">方向</th>
                          <th className="text-right px-3 py-2.5 font-medium">成交价</th>
                          <th className="text-right px-3 py-2.5 font-medium">数量</th>
                          <th className="text-right px-3 py-2.5 font-medium">手续费</th>
                          <th className="text-left px-3 py-2.5 font-medium">备注</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {(runDetail.trades || []).slice(0, 80).map((t, i) => (
                          <tr key={i} className="hover:bg-card-subtle">
                            <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground whitespace-nowrap">{String(t.ts).slice(0, 16)}</td>
                            <td className="px-3 py-2 font-mono">{t.symbol}</td>
                            <td className="px-3 py-2">
                              <Badge variant={t.side === 'buy' || t.side === '买入' ? 'pos' : 'neg'}>{t.side}</Badge>
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtNum(t.price, 2)}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">{t.qty}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-muted-foreground">{fmtNum(t.fee, 2)}</td>
                            <td className="px-3 py-2 text-muted-foreground truncate max-w-[200px]">{t.reason || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </TabsContent>

              <TabsContent value="logs" className="mt-0">
                <Card className="divide-y divide-border font-mono text-[11.5px] max-h-[420px] overflow-y-auto">
                  {(runDetail.log || []).map((l, i) => (
                    <div key={i} className="px-3.5 py-2 flex gap-3">
                      <span className="text-muted-foreground shrink-0">{String(l.ts).slice(0, 19)}</span>
                      <span className={cn('shrink-0 font-semibold', l.level === 'ERROR' ? 'text-err' : l.level === 'WARN' ? 'text-warn' : 'text-primary')}>{l.level}</span>
                      <span className="break-all">{l.message}</span>
                    </div>
                  ))}
                </Card>
              </TabsContent>
            </Tabs>
          )}
        </section>
      </div>

      {/* Save Version Dialog */}
      <Dialog open={saveVerOpen} onOpenChange={setSaveVerOpen}>
        <DialogContent title="保存策略正式版本" size="sm">
          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">保存版本将冻结当前代码与所选回测快照，可供仿真盘绑定运行。</p>
            <Input value={verName} onChange={(e) => setVerName(e.target.value)} placeholder={`例如：v${versions.length + 1}.0 正式基线`} autoFocus />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setSaveVerOpen(false)}>取消</Button>
              <Button size="sm" onClick={handleSaveVersion}>确认保存</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Symbol Performance & Trade Markers Dialog */}
      <Dialog open={!!symbolModal} onOpenChange={(v) => !v && setSymbolModal(null)}>
        <DialogContent
          title={symbolModal ? `${symbolModal.name || symbolModal.symbol} · 标的回测明细` : '标的回测明细'}
          description={symbolModal ? `${symbolModal.symbol} · 收盘价走势与买卖点标注（▲ 买入 · ▼ 卖出）` : undefined}
          size="lg"
        >
          {symbolModal && (() => {
            const symTrades = (runDetail?.trades || []).filter((t: any) => t.symbol === symbolModal.symbol)
            return (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {[
                    { l: '已实现盈亏', v: fmtNum(symbolModal.realized_pnl, 2, true), c: signColor(symbolModal.realized_pnl) },
                    { l: '手续费', v: fmtNum(symbolModal.fee, 2), c: 'text-muted-foreground' },
                    { l: '净盈亏', v: fmtNum(symbolModal.net_pnl, 2, true), c: signColor(symbolModal.net_pnl) },
                    { l: '交易笔数', v: String(symTrades.length), c: '' },
                  ].map((k) => (
                    <Card key={k.l} className="px-3 py-2 flex flex-col gap-0.5">
                      <span className="text-[11px] text-muted-foreground">{k.l}</span>
                      <span className={cn('font-mono tabular-nums text-[15px] font-semibold', k.c)}>{k.v}</span>
                    </Card>
                  ))}
                </div>

                <Card className="p-3.5">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-semibold">区间收盘价与买卖点</span>
                    <span className="text-[11px] text-muted-foreground font-mono">
                      <span className="text-pos">▲ 买入</span> · <span className="text-neg">▼ 卖出</span>
                    </span>
                  </div>
                  {symbolBarsLoading ? (
                    <div className="h-[220px] flex items-center justify-center text-xs text-muted-foreground">正在加载真实行情 K 线...</div>
                  ) : symbolBars.length > 0 ? (
                    <SymbolTradeChart bars={symbolBars} trades={symTrades as any[]} height={220} />
                  ) : (
                    <div className="h-[140px] flex items-center justify-center text-xs text-muted-foreground">暂无该标的日线行情数据</div>
                  )}
                </Card>

                {symTrades.length > 0 && (
                  <Card className="overflow-hidden">
                    <div className="px-3.5 py-2 border-b border-border bg-card-subtle text-xs font-semibold">
                      该标的交易时间线 ({symTrades.length} 笔)
                    </div>
                    <div className="max-h-[190px] overflow-y-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-border bg-card-subtle/60 text-muted-foreground">
                            <th className="text-left px-3.5 py-2">时间</th>
                            <th className="text-left px-2.5 py-2">方向</th>
                            <th className="text-right px-2.5 py-2">价格</th>
                            <th className="text-right px-3.5 py-2">数量</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border font-mono tabular-nums">
                          {symTrades.map((t: any, idx: number) => {
                            const isBuy = String(t.side || '').toLowerCase().includes('buy') || String(t.side || '').includes('买')
                            return (
                              <tr key={idx}>
                                <td className="px-3.5 py-1.5 text-muted-foreground">{String(t.ts || t.time || '').slice(0, 16)}</td>
                                <td className={cn('px-2.5 py-1.5 font-sans font-semibold', isBuy ? 'text-pos' : 'text-neg')}>
                                  {isBuy ? '买入' : '卖出'}
                                </td>
                                <td className="px-2.5 py-1.5 text-right">{fmtNum(t.price, 2)}</td>
                                <td className="px-3.5 py-1.5 text-right">{fmtNum(t.quantity || t.qty || t.volume, 0)}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                )}
              </div>
            )
          })()}
        </DialogContent>
      </Dialog>
    </div>
  )
}
