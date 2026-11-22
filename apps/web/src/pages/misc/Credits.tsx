/*
 * 算力 —— 对齐 prototype/sol-6.2/app.js pages.credits：
 * 可用算力卡（muted 标签 + 大数字）+ 明细表（时间/任务/算力变动[/余额]）。
 * 数据：GET /quantApi/userWallet/myWallet；GET /quantApi/userWallet/ledger?offset&limit。
 * delta 负数红色 −（U+2212），正数绿色 +；余额变化同步 store.credits（侧栏角标）。
 */
import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { formatAmount, formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/app'
import type { Page, Wallet } from '@/types/api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DataTable } from '@/components/ui/table'
import { Skeleton } from '@/components/ui/skeleton'

interface LedgerEntry {
  created_at: string
  title: string
  delta: number | null
  balance: number | null
}

const PAGE_SIZE = 20

/** 算力变动：负数 −（U+2212）红、正数 + 绿、缺失 — */
function DeltaCell({ delta }: { delta: number | null }) {
  if (delta == null) return <span className="text-muted">—</span>
  if (delta < 0) return <span className="text-negative">{formatAmount(delta, 0)}</span>
  if (delta > 0) return <span className="text-positive">+{formatAmount(delta, 0, false)}</span>
  return <span className="text-muted">0</span>
}

export default function CreditsPage() {
  const setCredits = useAppStore((s) => s.setCredits)

  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [items, setItems] = useState<LedgerEntry[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const load = useCallback(async (offset: number) => {
    offset === 0 ? setLoading(true) : setLoadingMore(true)
    setError(null)
    try {
      const [w, ledger] = await Promise.all([
        offset === 0 ? api.get<Wallet>('/quantApi/userWallet/myWallet') : Promise.resolve(null),
        api.get<Page<LedgerEntry>>('/quantApi/userWallet/ledger', { offset, limit: PAGE_SIZE }),
      ])
      if (w) {
        setWallet(w)
        setCredits(w.computingPower)
      }
      setItems((prev) => (offset === 0 ? ledger.items : [...prev, ...ledger.items]))
      setTotal(ledger.total)
      setHasMore(ledger.has_more)
    } catch (err) {
      setError(err as Error)
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }, [setCredits])

  useEffect(() => {
    void load(0)
  }, [load])

  return (
    <article className="page h-full overflow-auto rounded-panel border border-line bg-paper">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-[25px] pt-[23px] pb-[19px]">
        <div>
          <h1>算力</h1>
          <p className="mt-1 text-muted">研究试算额度与扣减明细</p>
        </div>
      </header>

      <div className="grid gap-3.5 px-[25px] py-[21px]">
        {loading ? (
          <>
            <Card className="grid gap-2.5">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-10 w-40" />
            </Card>
            <div className="grid gap-2.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          </>
        ) : error ? (
          <div className="flex flex-col items-center gap-2 px-3.5 py-10 text-center text-muted">
            <h3 className="text-ink">加载失败</h3>
            <p className="text-sm">{error.message}</p>
            <Button onClick={() => void load(0)}>重试</Button>
          </div>
        ) : (
          <>
            <Card className="grid gap-2.5">
              <p className="text-muted">可用算力</p>
              <h1 className="tnum">{(wallet?.computingPower ?? 0).toLocaleString('zh-CN')}</h1>
              {(wallet?.giftBalance != null || wallet?.freeBalance != null) && (
                <p className="text-sm text-muted">
                  {[
                    wallet?.freeBalance != null && `免费额度 ${formatAmount(wallet.freeBalance, 0, false)}`,
                    wallet?.giftBalance != null && `赠送额度 ${formatAmount(wallet.giftBalance, 0, false)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </Card>

            <DataTable
              headers={['时间', '任务', '算力变动', '余额']}
              rows={items.map((row) => [
                <span className="tnum">{formatDateTime(row.created_at)}</span>,
                row.title,
                <DeltaCell delta={row.delta} />,
                <span className={cn('tnum')}>
                  {row.balance != null ? formatAmount(row.balance, 0, false) : '—'}
                </span>,
              ])}
            />

            {hasMore && (
              <div className="flex justify-center">
                <Button disabled={loadingMore} onClick={() => void load(items.length)}>
                  {loadingMore ? '加载中…' : `加载更多（${items.length}/${total}）`}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </article>
  )
}
