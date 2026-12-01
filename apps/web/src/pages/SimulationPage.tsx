import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiDownload, apiRequest, TRADE_PREFIX } from '@/lib/api'
import { cn, fmtNum, fmtPct, highlightPython, signColor } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, EmptyState, Input, KpiStrip, MarketBadge, StatusBadge } from '@/components/ui/primitives'
import { Dialog, DialogContent, SelectBox, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/overlays'
import { EquityChart, MonthlyHeatmap } from '@/components/charts/Charts'
import type { SimulationAccount } from '@/types/api'

interface VersionedStrategy {
  id: string
  name: string
  market: 'stock' | 'futures'
  versions: { id: string; version_number: number; name: string }[]
}

export function SimulationPage() {
  const navigate = useNavigate()
  const { pushToast, fetchGlobalStatus } = useAppStore()
  const [accounts, setAccounts] = useState<SimulationAccount[]>([])
  const [selectedId, setSelectedId] = useState<string>('')
  const [detail, setDetail] = useState<SimulationAccount | null>(null)
  const [funds, setFunds] = useState<Record<string, any> | null>(null)
  const [positions, setPositions] = useState<any[]>([])
  const [orders, setOrders] = useState<any[]>([])
  const [trades, setTrades] = useState<any[]>([])
  const [curve, setCurve] = useState<{ ts: string; equity: number }[]>([])
  const [logs, setLogs] = useState<any[]>([])
  const [source, setSource] = useState<string>('')
  const [perf, setPerf] = useState<any>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [versionedStrats, setVersionedStrats] = useState<VersionedStrategy[]>([])
  const [pickStratId, setPickStratId] = useState('')
  const [pickVerId, setPickVerId] = useState('')
  const [initCash, setInitCash] = useState('1000000')
  const [accName, setAccName] = useState('')
  const [delOpen, setDelOpen] = useState(false)
  const [delConfirmName, setDelConfirmName] = useState('')

  const loadAccounts = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: SimulationAccount[] }>('/simulation-accounts?limit=20')
      const list = res.items || []
      setAccounts(list)
      setSelectedId((prev) => (prev && list.some((a) => a.id === prev) ? prev : list[0]?.id || ''))
    } catch {}
  }, [])

  useEffect(() => {
    loadAccounts()
  }, [loadAccounts])

  const loadDetail = useCallback(async (aid: string) => {
    if (!aid) return
    try {
      const [acc, f, pos, ord, trd, crv, lg, src, pf] = await Promise.all([
        apiRequest<SimulationAccount>(`/simulation-accounts/${aid}`),
        apiRequest<any>(`${TRADE_PREFIX}/${aid}/funds`, { rawPath: true }).catch(() => null),
        apiRequest<{ items: any[] }>(`${TRADE_PREFIX}/${aid}/positions`, { rawPath: true }).catch(() => ({ items: [] })),
        apiRequest<{ items: any[] }>(`${TRADE_PREFIX}/${aid}/orders?count=50`, { rawPath: true }).catch(() => ({ items: [] })),
        apiRequest<{ items: any[] }>(`${TRADE_PREFIX}/${aid}/trades?count=50`, { rawPath: true }).catch(() => ({ items: [] })),
        apiRequest<{ bars: { ts: string; equity: number }[] }>(`${TRADE_PREFIX}/${aid}/curves/minute`, { rawPath: true }).catch(() => ({ bars: [] })),
        apiRequest<{ items: any[] }>(`${TRADE_PREFIX}/${aid}/logs?count=50`, { rawPath: true }).catch(() => ({ items: [] })),
        apiRequest<{ code?: string }>(`${TRADE_PREFIX}/${aid}/source`, { rawPath: true }).catch(() => ({ code: '' })),
        apiRequest<any>(`${TRADE_PREFIX}/${aid}/performance?range=all`, { rawPath: true }).catch(() => null),
      ])
      setDetail(acc)
      setFunds(f)
      setPositions(pos.items || [])
      setOrders(ord.items || [])
      setTrades(trd.items || [])
      setCurve(crv.bars || [])
      setLogs(lg.items || [])
      setSource(src?.code || '')
      setPerf(pf)
    } catch {}
  }, [])

  useEffect(() => {
    if (selectedId) loadDetail(selectedId)
  }, [selectedId, loadDetail])

  const openCreate = async () => {
    setCreateOpen(true)
    try {
      const res = await apiRequest<{ items: VersionedStrategy[] }>('/strategy/versioned-page?limit=50')
      const eligible = (res.items || []).filter((s) => (s.market === 'stock' || s.market === 'futures') && s.versions?.length > 0)
      setVersionedStrats(eligible)
      if (eligible[0]) {
        setPickStratId(eligible[0].id)
        setPickVerId(eligible[0].versions[0]?.id || '')
      }
    } catch {}
  }

  const handleCreate = async () => {
    if (!pickStratId || !pickVerId) {
      pushToast({ title: '请先在策略详情保存至少一个正式版本', variant: 'warning' })
      return
    }
    try {
      const res = await apiRequest<{ id: string }>('/simulation-accounts', {
        method: 'POST',
        body: { strategy_id: pickStratId, version_id: pickVerId, init_cash: Number(initCash) || 1000000, name: accName.trim() || undefined },
      })
      setCreateOpen(false)
      setAccName('')
      pushToast({ title: '仿真账户已创建', variant: 'success' })
      await loadAccounts()
      fetchGlobalStatus()
      setSelectedId(res.id)
    } catch (err: any) {
      pushToast({ title: '创建失败', description: err.message, variant: 'error' })
    }
  }

  const handleControl = async (action: 'start' | 'stop' | 'restart') => {
    if (!detail) return
    try {
      await apiRequest(`/simulation-accounts/${detail.id}/${action}`, { method: 'POST' })
      pushToast({
        title: action === 'start' ? '仿真账户已启动' : action === 'stop' ? '仿真账户已停止（持仓保持保留）' : '仿真账户已重启',
        variant: action === 'stop' ? 'warning' : 'success',
      })
      await loadAccounts()
      loadDetail(detail.id)
      fetchGlobalStatus()
    } catch (err: any) {
      pushToast({ title: '控制失败', description: err.message, variant: 'error' })
    }
  }

  const handleDeleteAccount = async () => {
    if (!detail || delConfirmName.trim() !== detail.name) return
    try {
      await apiRequest(`/simulation-accounts/${detail.id}?confirm_name=${encodeURIComponent(detail.name)}`, { method: 'DELETE' })
      setDelOpen(false)
      setDelConfirmName('')
      setDetail(null)
      pushToast({ title: '仿真账户已删除' })
      await loadAccounts()
      fetchGlobalStatus()
    } catch (err: any) {
      pushToast({ title: '删除失败', description: err.message, variant: 'error' })
    }
  }

  const isFut = detail?.market === 'futures'
  const status = detail?.trading_status || detail?.status || 'stopped'

  useEffect(() => {
    if (!detail?.id || status !== 'running') return
    const timer = window.setInterval(() => {
      loadDetail(detail.id)
    }, 6000)
    return () => window.clearInterval(timer)
  }, [detail?.id, status, loadDetail])

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-3 sm:gap-4 border-b border-border px-4 py-3 sm:px-7 sm:py-4 shrink-0">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold tracking-[0.12em] uppercase text-muted-foreground">Paper Trading & Simulation</div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">仿真盘</h1>
          <p className="text-xs text-muted-foreground mt-0.5">绑定已保存策略版本，使用虚拟资金与实时行情检验策略表现；不接入真实资金。</p>
        </div>
        <Button size="sm" onClick={openCreate} className="shrink-0">
          <Icon name="plus" size={14} /> 新建仿真账户
        </Button>
      </header>

      {accounts.length === 0 ? (
        <div className="flex-1 flex items-center justify-center p-4 sm:p-7 bg-background">
          <Card className="w-full max-w-[540px] p-2">
            <EmptyState
              icon={<Icon name="monitor" size={22} />}
              title="尚未创建虚拟仿真盘账户"
              description="将已保存正式版本的股票或期货策略绑定到虚拟账户，接入 akshare 实时行情验证信号与风控表现。"
              action={
                <Button size="sm" onClick={openCreate}>
                  <Icon name="plus" size={14} /> 新建首个仿真账户
                </Button>
              }
            />
          </Card>
        </div>
      ) : (
      <>
      {/* Mobile & Tablet Account Pill Bar (< 1024px) */}
      <div className="lg:hidden border-b border-border bg-card-subtle px-3.5 py-2 shrink-0 flex items-center gap-1.5 overflow-x-auto scrollbar-none">
        {accounts.map((a) => {
          const st = a.trading_status || a.status
          const active = selectedId === a.id
          return (
            <button
              key={a.id}
              type="button"
              onClick={() => setSelectedId(a.id)}
              className={cn(
                'inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium shrink-0 whitespace-nowrap transition-colors cursor-pointer',
                active ? 'bg-card border-primary/45 text-foreground shadow-2xs font-semibold' : 'border-border/70 bg-background text-muted-foreground'
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', st === 'running' ? 'bg-ok animate-pulse' : 'bg-muted-foreground/40')} />
              <span>{a.name}</span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Account List (Desktop >= 1024px) */}
        <aside className="hidden lg:flex lg:w-[276px] border-r border-border bg-card-subtle/50 flex-col min-h-0 shrink-0">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between text-xs font-semibold">
            <span>仿真账户 ({accounts.length}/5)</span>
            <Badge variant="ok">{accounts.filter((a) => (a.trading_status || a.status) === 'running').length} 运行中</Badge>
          </div>
          <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setSelectedId(a.id)}
                className={cn(
                  'w-full text-left rounded-xl p-3 border transition-colors cursor-pointer flex flex-col gap-1',
                  selectedId === a.id ? 'bg-accent border-primary/35' : 'border-transparent hover:bg-card'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[0.8125rem] font-semibold truncate">{a.name}</span>
                  <MarketBadge market={a.market} />
                </div>
                <div className="text-[0.6875rem] text-muted-foreground truncate">
                  {a.strategy_name} · v{a.version_number}
                </div>
                <div className="pt-0.5"><StatusBadge status={a.trading_status || a.status} /></div>
              </button>
            ))}
          </div>
        </aside>

        {/* Right Account Detail */}
        <section className="flex-1 min-w-0 overflow-y-auto p-3.5 sm:p-6 flex flex-col gap-4 bg-background">
          {!detail ? (
            <Card>
              <EmptyState icon={<Icon name="monitor" size={20} />} title="选择或创建一个仿真账户" description="支持股票与期货已保存版本策略的虚拟资金实时模拟。" />
            </Card>
          ) : (
            <>
              <Card className="p-4 flex flex-col gap-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-lg font-semibold">{detail.name}</h2>
                      <MarketBadge market={detail.market} />
                      <StatusBadge status={status} />
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      绑定策略：<strong className="text-foreground">{detail.strategy_name}</strong> · 版本{' '}
                      <code className="font-mono">v{detail.version_number}</code>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {status === 'running' ? (
                      <>
                        <Button variant="destructive-soft" size="sm" onClick={() => handleControl('stop')}>
                          <Icon name="square" size={11} /> 停止运行
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => handleControl('restart')}>
                          <Icon name="refresh" size={13} /> 重启
                        </Button>
                      </>
                    ) : (
                      <Button variant="pos-soft" size="sm" onClick={() => handleControl('start')}>
                        <Icon name="play" size={11} /> 启动运行
                      </Button>
                    )}
                    <Button variant="secondary" size="sm" onClick={() => loadDetail(detail.id)}>
                      <Icon name="refresh" size={13} /> 刷新
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => apiDownload(`${TRADE_PREFIX}/${detail.id}/daily-report.xlsx`, `${detail.name}_日报.xlsx`, true).catch((e) => pushToast({ title: '导出失败', description: e.message, variant: 'error' }))}
                    >
                      <Icon name="download" size={13} /> Excel 日报
                    </Button>
                    <Button variant="ghost" size="icon" className="text-err hover:text-err" title="删除该仿真账户" onClick={() => setDelOpen(true)}>
                      <Icon name="trash" size={14} />
                    </Button>
                  </div>
                </div>

                {funds && (
                  <KpiStrip
                    cols={5}
                    items={
                      isFut
                        ? [
                            { label: '可用资金', value: fmtNum(funds.availableFunds, 0) },
                            { label: '占用保证金', value: fmtNum(funds.margin, 0), sub: `占比 ${fmtPct(funds.marginRatio, 1, true, false)}` },
                            { label: '杠杆倍数', value: funds.contractLeverage != null ? `${Number(funds.contractLeverage).toFixed(2)}x` : '—' },
                            { label: '净敞口率', value: fmtPct(funds.netExposureRatio, 1, true) },
                            { label: '持仓盈亏', value: fmtNum(funds.holdingPnl, 0, true), valueClass: signColor(funds.holdingPnl) },
                          ]
                        : [
                            { label: '总资产 / 净值', value: fmtNum(funds.netValue, 0) },
                            { label: '可用资金', value: fmtNum(funds.availableFunds, 0) },
                            { label: '持仓市值', value: fmtNum(funds.marketValue, 0) },
                            { label: '累计盈亏', value: fmtNum(funds.totalProfit, 2, true), valueClass: signColor(funds.totalProfit) },
                            { label: '累计手续费', value: fmtNum(funds.totalCommission, 2) },
                          ]
                    }
                  />
                )}
              </Card>

              <Tabs defaultValue="overview" className="flex flex-col gap-4">
                <TabsList className="bg-card px-3 rounded-xl border border-border">
                  <TabsTrigger value="overview">分钟权益曲线</TabsTrigger>
                  <TabsTrigger value="positions">持仓 ({positions.length})</TabsTrigger>
                  <TabsTrigger value="orders">委托 ({orders.length})</TabsTrigger>
                  <TabsTrigger value="trades">成交 ({trades.length})</TabsTrigger>
                  <TabsTrigger value="perf">绩效与月度热力</TabsTrigger>
                  <TabsTrigger value="logs">日志 ({logs.length})</TabsTrigger>
                  <TabsTrigger value="source">运行源码</TabsTrigger>
                </TabsList>

                <TabsContent value="overview" className="mt-0">
                  <Card className="p-4">
                    <h4 className="text-[13px] font-semibold mb-2">账户分钟权益走势</h4>
                    {curve.length > 1 ? <EquityChart data={curve} height={240} primaryLabel="仿真净值" /> : <EmptyState title="暂无分钟权益点" description="启动仿真账户后将实时推进分钟线权益。" />}
                  </Card>
                </TabsContent>

                <TabsContent value="positions" className="mt-0">
                  <Card className="overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                            <th className="text-left px-4 py-2.5">标的</th>
                            <th className="text-right px-3 py-2.5">总持 / 可卖</th>
                            <th className="text-right px-3 py-2.5">成本价</th>
                            <th className="text-right px-3 py-2.5">最新价</th>
                            <th className="text-right px-4 py-2.5">浮动盈亏</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border font-mono tabular-nums whitespace-nowrap">
                          {positions.map((p, i) => (
                            <tr key={i}>
                              <td className="px-4 py-2.5 font-semibold">{p.symbol}</td>
                              <td className="px-3 py-2.5 text-right">{p.volume} / {p.sellable}</td>
                              <td className="px-3 py-2.5 text-right">{fmtNum(p.costPrice, 2)}</td>
                              <td className="px-3 py-2.5 text-right">{fmtNum(p.lastPrice, 2)}</td>
                              <td className={cn('px-4 py-2.5 text-right font-semibold', signColor(p.floatPnl ?? p.holdPnl))}>
                                {fmtNum(p.floatPnl ?? p.holdPnl, 2, true)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {positions.length === 0 && <EmptyState title="当前空仓" />}
                  </Card>
                </TabsContent>

                <TabsContent value="orders" className="mt-0">
                  <Card className="overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                            <th className="text-left px-4 py-2.5">时间</th>
                            <th className="text-left px-3 py-2.5">标的</th>
                            <th className="text-left px-3 py-2.5">方向</th>
                            <th className="text-right px-3 py-2.5">价格</th>
                            <th className="text-right px-3 py-2.5">数量</th>
                            <th className="text-left px-4 py-2.5">状态</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border font-mono whitespace-nowrap">
                          {orders.map((o, i) => (
                            <tr key={i}>
                              <td className="px-4 py-2 text-muted-foreground">{String(o.ts || o.created_at || '').slice(0, 19)}</td>
                              <td className="px-3 py-2">{o.symbol}</td>
                              <td className="px-3 py-2"><Badge variant={o.side === 'buy' ? 'pos' : 'neg'}>{o.side}</Badge></td>
                              <td className="px-3 py-2 text-right">{fmtNum(o.price, 2)}</td>
                              <td className="px-3 py-2 text-right">{o.qty}</td>
                              <td className="px-4 py-2">{o.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {orders.length === 0 && <EmptyState title="暂无委托记录" />}
                  </Card>
                </TabsContent>

                <TabsContent value="trades" className="mt-0">
                  <Card className="overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                            <th className="text-left px-4 py-2.5">时间</th>
                            <th className="text-left px-3 py-2.5">标的</th>
                            <th className="text-left px-3 py-2.5">方向</th>
                            <th className="text-right px-3 py-2.5">成交价</th>
                            <th className="text-right px-3 py-2.5">数量</th>
                            <th className="text-right px-4 py-2.5">手续费</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border font-mono whitespace-nowrap">
                          {trades.map((t, i) => (
                            <tr key={i}>
                              <td className="px-4 py-2 text-muted-foreground">{String(t.ts || '').slice(0, 19)}</td>
                              <td className="px-3 py-2">{t.symbol}</td>
                              <td className="px-3 py-2"><Badge variant={t.side === 'buy' ? 'pos' : 'neg'}>{t.side}</Badge></td>
                              <td className="px-3 py-2 text-right">{fmtNum(t.price, 2)}</td>
                              <td className="px-3 py-2 text-right">{t.qty}</td>
                              <td className="px-4 py-2 text-right">{fmtNum(t.fee, 2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {trades.length === 0 && <EmptyState title="暂无成交记录" />}
                  </Card>
                </TabsContent>

                <TabsContent value="perf" className="mt-0">
                  <Card className="p-4 flex flex-col gap-3">
                    <h4 className="text-[13px] font-semibold">月度收益热力分布</h4>
                    <MonthlyHeatmap items={perf?.monthly_returns || []} />
                  </Card>
                </TabsContent>

                <TabsContent value="logs" className="mt-0">
                  <Card className="divide-y divide-border font-mono text-[11.5px] max-h-[380px] overflow-y-auto">
                    {logs.map((l, i) => (
                      <div key={i} className="px-3.5 py-2 flex gap-3">
                        <span className="text-muted-foreground shrink-0">{String(l.ts || '').slice(0, 19)}</span>
                        <span>{l.message}</span>
                      </div>
                    ))}
                    {logs.length === 0 && <EmptyState title="暂无运行日志" />}
                  </Card>
                </TabsContent>

                <TabsContent value="source" className="mt-0">
                  <Card className="p-4">
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="text-[13px] font-semibold">冻结版本源码快照 (只读)</h4>
                      <Badge variant="neutral">v{detail.version_number}</Badge>
                    </div>
                    <pre
                      className="rounded-xl border border-border bg-[var(--code-bg)] p-3.5 font-mono text-xs overflow-x-auto"
                      dangerouslySetInnerHTML={{ __html: highlightPython(source || '# 暂无源码') }}
                    />
                  </Card>
                </TabsContent>
              </Tabs>
            </>
          )}
        </section>
      </div>
      </>
      )}

      {/* Create Simulation Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent title="新建仿真盘账户" description="仅支持选择包含已保存正式版本的股票或期货策略（草稿回测不会自动保存版本）。" size="sm">
          <div className="flex flex-col gap-3">
            {versionedStrats.length === 0 ? (
              <div className="rounded-xl border border-warn/30 bg-warn-soft p-3.5 text-xs text-warn flex flex-col gap-2.5">
                <div>当前尚无已保存「正式版本」的股票或期货策略。请先在策略详情页完成一次回测后点击右侧「保存版本」。</div>
                <div>
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      setCreateOpen(false)
                      navigate('/strategies')
                    }}
                  >
                    前往策略库保存正式版本 →
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div>
                  <label className="text-xs text-muted-foreground block mb-1">绑定策略</label>
                  <SelectBox
                    value={pickStratId}
                    onValueChange={(val) => {
                      setPickStratId(val)
                      const st = versionedStrats.find((x) => x.id === val)
                      setPickVerId(st?.versions[0]?.id || '')
                    }}
                    options={versionedStrats.map((s) => ({
                      value: s.id,
                      label: `[${s.market === 'futures' ? '期货' : '股票'}] ${s.name}`,
                    }))}
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground block mb-1">绑定版本</label>
                  <SelectBox
                    value={pickVerId}
                    onValueChange={setPickVerId}
                    options={(versionedStrats.find((x) => x.id === pickStratId)?.versions || []).map((v) => ({
                      value: v.id,
                      label: `v${v.version_number} · ${v.name}`,
                    }))}
                    className="w-full font-mono"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-xs text-muted-foreground block mb-1">初始虚拟资金 (元)</label>
                    <Input type="number" value={initCash} onChange={(e) => setInitCash(e.target.value)} className="font-mono" />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground block mb-1">账户名称 (可选)</label>
                    <Input value={accName} onChange={(e) => setAccName(e.target.value)} placeholder="自动命名" />
                  </div>
                </div>
              </>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>取消</Button>
              <Button size="sm" disabled={!pickVerId} onClick={handleCreate}>创建账户</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={delOpen} onOpenChange={(v) => { setDelOpen(v); if (!v) setDelConfirmName('') }}>
        <DialogContent title="确认删除仿真账户" size="sm">
          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              确定删除仿真账户 <strong className="text-foreground">{detail?.name}</strong>？释放后可重新创建新仿真账户（上限 5 个）。
            </p>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">
                请输入 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">{detail?.name}</code> 确认
              </label>
              <Input value={delConfirmName} onChange={(e) => setDelConfirmName(e.target.value)} placeholder={detail?.name} />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={() => setDelOpen(false)}>取消</Button>
              <Button variant="destructive" size="sm" disabled={delConfirmName.trim() !== detail?.name} onClick={handleDeleteAccount}>
                永久删除
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
