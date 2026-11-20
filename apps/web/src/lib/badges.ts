/*
 * 全局角标（未读数 / 算力余额）：AppShell 挂载、聚焦、定时，以及工作台 run_finished 后调用。
 */
import { api } from '@/lib/api'
import { useAppStore } from '@/store/app'
import type { UnreadSummary, Wallet } from '@/types/api'

export async function refreshBadges() {
  const store = useAppStore.getState()
  if (!store.token) return
  try {
    const wallet = await api.get<Wallet>('/pandaApi/userWallet/myWallet')
    useAppStore.getState().setCredits(wallet.computingPower)
  } catch {
    /* 静默：角标失败不打扰 */
  }
  try {
    const summary = await api.get<UnreadSummary>('/pandaApi/systemMessage/summary')
    useAppStore.getState().setUnreadCount(summary.unreadCount)
  } catch {
    /* 静默 */
  }
}
