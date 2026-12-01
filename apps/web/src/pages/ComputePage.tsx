import { useCallback, useEffect, useState } from 'react'
import { apiRequest, WALLET_PREFIX } from '@/lib/api'
import { cn, downloadBlob, fmtTime } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, EmptyState, KpiStrip } from '@/components/ui/primitives'
import { Dialog, DialogContent } from '@/components/ui/overlays'
import type { WalletInfo } from '@/types/api'

interface LedgerRow {
  created_at: string
  title: string
  delta: number
  balance?: number
}

function categorize(reason: string): string {
  if (/对话|推理|模型|llm|chat|agent/i.test(reason)) return '对话推理'
  if (/回测|backtest/i.test(reason)) return '策略回测'
  if (/因子|factor/i.test(reason)) return '因子分析'
  if (/调优|tuning/i.test(reason)) return '参数调优'
  if (/技能|skill/i.test(reason)) return 'QuantSkill'
  return '其他消耗'
}

const BAR_COLORS = ['#3148A2', '#0D8797', '#B0670E', '#C06338', '#7A3E9D', '#6C7284']
const TOPUP_PACKS = [
  { amount: 500, price: 99, tag: '入门' },
  { amount: 1500, price: 279, tag: '推荐' },
  { amount: 5000, price: 899, tag: '研究团队' },
  { amount: 15000, price: 2499, tag: '机构专享' },
]

export function ComputePage() {
  const { wallet: storeWallet, fetchGlobalStatus, pushToast } = useAppStore()
  const [wallet, setWallet] = useState<WalletInfo | null>(storeWallet)
  const [ledger, setLedger] = useState<LedgerRow[]>([])
  const [loading, setLoading] = useState(true)
  const [topupOpen, setTopupOpen] = useState(false)
  const [selectedPack, setSelectedPack] = useState(1)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [w, l] = await Promise.all([
        apiRequest<WalletInfo>(`${WALLET_PREFIX}/myWallet`, { rawPath: true }).catch(() => null),
        apiRequest<{ items: LedgerRow[] }>(`${WALLET_PREFIX}/ledger?limit=100`, { rawPath: true }).catch(() => ({ items: [] })),
      ])
      if (w) setWallet(w)
      setLedger(l?.items || [])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    fetchGlobalStatus()
  }, [load, fetchGlobalStatus])

  const spentRows = ledger.filter((r) => (r.delta ?? 0) < 0)
  const totalSpent = spentRows.reduce((acc, r) => acc + Math.abs(r.delta || 0), 0)
  const catMap = new Map<string, number>()
  for (const r of spentRows) {
    const c = categorize(r.title || '')
    catMap.set(c, (catMap.get(c) || 0) + Math.abs(r.delta || 0))
  }
  const categories = Array.from(catMap.entries()).sort((a, b) => b[1] - a[1])
  const remaining = wallet?.computingPower ?? 0

  const handleExportCsv = () => {
    const header = ['时间', '事由', '类别', '变动', '变动后余额']
    const rows = ledger.map((r) => [
      r.created_at || '',
      r.title || '',
      categorize(r.title || ''),
      String(r.delta ?? 0),
      String(r.balance ?? ''),
    ])
    const csv = [header, ...rows].map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n')
    downloadBlob('\ufeff' + csv, 'quantastral_compute_ledger.csv', 'text/csv;charset=utf-8')
    pushToast({ title: '算力明细 CSV 已导出', variant: 'success' })
  }

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 border-b border-border px-4 py-3 sm:px-7 sm:py-4 shrink-0">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold tracking-[0.12em] uppercase text-muted-foreground">Compute & Quota</div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">算力中心</h1>
          <p className="text-xs text-muted-foreground mt-0.5">对话推理、沙箱回测、因子分析与参数调优共用同一算力余额，实时透明计量。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={handleExportCsv} disabled={!ledger.length}>
            <Icon name="download" size={13} /> 导出明细 CSV
          </Button>
          <Button size="sm" onClick={() => setTopupOpen(true)}>
            <Icon name="zap" size={13} /> 补充算力
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-7 sm:py-5">
        <div className="mx-auto max-w-[1200px] flex flex-col gap-5">
          <KpiStrip
            cols={4}
            items={[
              { label: '当前可用算力', value: remaining.toLocaleString(), valueClass: 'text-brass', sub: '全模块实时余额' },
              { label: '初始与获赠总额', value: (remaining + totalSpent).toLocaleString(), valueClass: 'text-primary', sub: '含初始配额与订阅赠送' },
              { label: '累计已消耗', value: totalSpent.toLocaleString(), sub: `共 ${spentRows.length} 笔扣减` },
              { label: '账单审计流水', value: `${ledger.length} 条`, sub: '支持 CSV 导出核对' },
            ]}
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Stacked Consumption Breakdown */}
            <Card className="p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[13.5px] font-semibold">算力消耗构成</h2>
                  <p className="text-[11.5px] text-muted-foreground mt-0.5">按量化研究用途自动归类</p>
                </div>
                <span className="font-mono tabular-nums text-xs text-muted-foreground">总计 {totalSpent.toLocaleString()} 点</span>
              </div>

              {categories.length > 0 ? (
                <>
                  <div className="h-3.5 w-full rounded-full bg-muted overflow-hidden flex">
                    {categories.map(([cat, val], idx) => (
                      <div
                        key={cat}
                        style={{
                          width: `${(val / Math.max(1, totalSpent)) * 100}%`,
                          backgroundColor: BAR_COLORS[idx % BAR_COLORS.length],
                        }}
                        title={`${cat}: ${val} 点 (${((val / Math.max(1, totalSpent)) * 100).toFixed(1)}%)`}
                      />
                    ))}
                  </div>
                  <div className="flex flex-col gap-2 text-xs">
                    {categories.map(([cat, val], idx) => (
                      <div key={cat} className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2">
                          <span className="h-2.5 w-2.5 rounded-xs shrink-0" style={{ backgroundColor: BAR_COLORS[idx % BAR_COLORS.length] }} />
                          <span className="font-medium">{cat}</span>
                        </span>
                        <span className="font-mono tabular-nums flex items-center gap-3">
                          <span className="font-semibold">{val.toLocaleString()}</span>
                          <span className="text-muted-foreground w-12 text-right">
                            {((val / Math.max(1, totalSpent)) * 100).toFixed(1)}%
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="py-8 text-center text-xs text-muted-foreground">暂无算力消耗记录，运行回测或发起对话后将自动汇总。</div>
              )}
            </Card>

            {/* Billing Rules */}
            <Card className="p-5 flex flex-col gap-3">
              <h2 className="text-[13.5px] font-semibold">计量规则说明</h2>
              <div className="grid grid-cols-2 gap-y-2.5 gap-x-4 text-xs">
                <div className="text-muted-foreground">AI 对话与代码生成</div>
                <div className="font-mono text-right">5 – 15 算力 / 轮</div>
                <div className="text-muted-foreground">单次策略沙箱回测</div>
                <div className="font-mono text-right">50 算力 / 次</div>
                <div className="text-muted-foreground">因子 IC 与分层分析</div>
                <div className="font-mono text-right">30 算力 / 次</div>
                <div className="text-muted-foreground">参数网格调优</div>
                <div className="font-mono text-right">20 算力 / 候选</div>
                <div className="text-muted-foreground">仿真盘与行情浏览</div>
                <div className="font-mono text-right text-ok">免费包含</div>
              </div>
              <div className="mt-auto rounded-lg border border-border bg-card-subtle px-3 py-2 text-[11.5px] text-muted-foreground leading-relaxed">
                任务提交前会明确提示预估消耗，支持取消未执行的队列任务；失败任务不重复扣费。
              </div>
            </Card>
          </div>

          {/* Ledger Table */}
          <Card className="overflow-hidden">
            <div className="px-5 py-3 border-b border-border bg-card-subtle flex items-center justify-between">
              <h2 className="text-[13.5px] font-semibold">消费与充值明细</h2>
              <span className="text-xs text-muted-foreground font-mono">共 {ledger.length} 条</span>
            </div>
            {loading ? (
              <div className="py-10 text-center text-xs text-muted-foreground">正在加载账单流水...</div>
            ) : ledger.length === 0 ? (
              <EmptyState icon={<Icon name="zap" size={20} />} title="暂无算力流水" description="发起对话、回测或因子分析后，扣费记录将实时展示在此处。" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-card-subtle/60 text-muted-foreground whitespace-nowrap">
                      <th className="text-left px-4 sm:px-5 py-2.5 font-medium">时间</th>
                      <th className="text-left px-3 py-2.5 font-medium">事由</th>
                      <th className="text-left px-3 py-2.5 font-medium">类别</th>
                      <th className="text-right px-3 py-2.5 font-medium">算力变动</th>
                      <th className="text-right px-4 sm:px-5 py-2.5 font-medium">变动后余额</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border whitespace-nowrap">
                    {ledger.map((r, i) => (
                      <tr key={i} className="hover:bg-card-subtle">
                        <td className="px-5 py-2.5 font-mono tabular-nums text-muted-foreground whitespace-nowrap">{fmtTime(r.created_at)}</td>
                        <td className="px-3 py-2.5 font-medium text-foreground">{r.title}</td>
                        <td className="px-3 py-2.5"><Badge variant="neutral">{categorize(r.title || '')}</Badge></td>
                        <td className={cn('px-3 py-2.5 text-right font-mono tabular-nums font-semibold', (r.delta ?? 0) >= 0 ? 'text-ok' : 'text-foreground')}>
                          {(r.delta ?? 0) >= 0 ? '+' : ''}{(r.delta ?? 0).toLocaleString()}
                        </td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                          {r.balance != null ? r.balance.toLocaleString() : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      </div>

      <Dialog open={topupOpen} onOpenChange={setTopupOpen}>
        <DialogContent title="补充算力包" description="演示环境暂不产生真实扣款，点击后展示充值确认提示。" size="sm">
          <div className="flex flex-col gap-3.5">
            <div className="grid grid-cols-2 gap-2.5">
              {TOPUP_PACKS.map((pk, idx) => (
                <button
                  key={pk.amount}
                  type="button"
                  onClick={() => setSelectedPack(idx)}
                  className={cn(
                    'rounded-xl border p-3 text-left transition-all cursor-pointer',
                    selectedPack === idx ? 'border-primary bg-accent ring-2 ring-primary/15' : 'border-border bg-card hover:border-foreground/20'
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-sm">{pk.amount.toLocaleString()} 点</span>
                    <Badge variant={selectedPack === idx ? 'accent' : 'neutral'}>{pk.tag}</Badge>
                  </div>
                  <div className="font-mono text-xs text-muted-foreground mt-1">¥ {pk.price}</div>
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={() => setTopupOpen(false)}>取消</Button>
              <Button
                size="sm"
                onClick={() => {
                  const pk = TOPUP_PACKS[selectedPack]
                  setTopupOpen(false)
                  pushToast({
                    title: `已提交 ${pk.amount.toLocaleString()} 算力补充申请`,
                    description: '本地演示模式默认内置充足算力，无需真实支付',
                    variant: 'success',
                  })
                }}
              >
                确认补充
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
