import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import type { Wallet } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { Badge } from '@/components/ui/badge'
import { Table, Td, Th, Tr } from '@/components/ui/table'
import { EmptyPane, ErrorPane, LoadingPane } from '@/components/ui/state'

interface LedgerItem { created_at: string; title: string; delta: number }

export default function CreditsPage() {
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [walletError, setWalletError] = useState<unknown>(null)
  const [ledger, setLedger] = useState<LedgerItem[] | null>(null)
  const [ledgerError, setLedgerError] = useState<unknown>(null)
  const [ledgerUnavailable, setLedgerUnavailable] = useState(false)

  useEffect(() => {
    api.get<Wallet>('/pandaApi/userWallet/myWallet').then(setWallet).catch(setWalletError)
    api
      .get<{ items: LedgerItem[] }>('/pandaApi/userWallet/ledger')
      .then((r) => setLedger(r.items))
      .catch((e) => {
        setLedgerError(e)
        setLedgerUnavailable(true)
      })
  }, [])

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader title="算力" description="研究试算额度与扣减明细" />
      <div className="grid gap-4">
        <section className="rounded-2xl border border-line bg-surface p-5">
          {walletError ? (
            <ErrorPane error={walletError} onRetry={() => api.get<Wallet>('/pandaApi/userWallet/myWallet').then(setWallet).catch(setWalletError)} />
          ) : !wallet ? (
            <LoadingPane />
          ) : (
            <>
              <p className="text-[13px] text-muted">可用算力</p>
              <p className="tnum mt-1 text-[1.81rem] font-bold leading-tight tracking-[-0.035em] text-ink">
                {wallet.computingPower.toLocaleString()}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Badge variant="outline">回测 50</Badge>
                <Badge variant="outline">因子分析 30</Badge>
                <Badge variant="outline">调优 20 / 候选</Badge>
                <Badge variant="outline">LLM 5 / 次</Badge>
                {wallet.debt > 0 && <Badge variant="bad">欠费 {wallet.debt}</Badge>}
              </div>
            </>
          )}
        </section>

        <section>
          <h2 className="mb-2 text-[15px] font-semibold text-ink">扣减明细</h2>
          {ledgerUnavailable && ledger == null ? (
            <EmptyPane
              title="明细暂不可用"
              hint="算力流水接口尚未就绪，余额信息见上方卡片；接口就绪后此处会展示逐笔扣减记录。"
            />
          ) : ledgerError ? (
            <ErrorPane error={ledgerError} onRetry={() => api.get<{ items: LedgerItem[] }>('/pandaApi/userWallet/ledger').then((r) => setLedger(r.items)).catch(setLedgerError)} />
          ) : ledger == null ? (
            <LoadingPane />
          ) : ledger.length === 0 ? (
            <EmptyPane title="暂无扣减记录" hint="运行回测、因子分析或调优任务后，扣减会出现在这里" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>时间</Th>
                  <Th>任务</Th>
                  <Th>算力变动</Th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((row, i) => (
                  <Tr key={i}>
                    <Td className="tnum whitespace-nowrap text-muted">{row.created_at}</Td>
                    <Td>{row.title}</Td>
                    <Td className={row.delta >= 0 ? 'tnum text-up' : 'tnum text-down'}>
                      {row.delta >= 0 ? '+' : '−'}
                      {Math.abs(row.delta).toLocaleString()}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </section>
        <p className="text-center text-xs text-muted/70">
          <Link to="/profile" className="text-accent hover:underline">个人中心</Link> ·
          {' '}<Link to="/settings" className="text-accent hover:underline">偏好设置</Link>
        </p>
      </div>
    </div>
  )
}
