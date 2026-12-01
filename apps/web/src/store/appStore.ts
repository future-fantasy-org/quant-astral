import { create } from 'zustand'
import { apiRequest, getStoredUser, getToken, MSG_PREFIX, setAuthStorage, WALLET_PREFIX } from '@/lib/api'
import type { Conversation, UserInfo, WalletInfo } from '@/types/api'

export type ThemeMode =
  | 'light'
  | 'dark'
  | 'system'
  | 'claude'
  | 'apple'
  | 'vercel'
  | 'volcengine'
  | 'golden'
  | 'tiktok'
export type FontSizeMode = 'small' | 'medium' | 'large'
export type UpDownMode = 'red' | 'green'

export interface ToastMsg {
  id: string
  title: string
  description?: string
  variant?: 'default' | 'success' | 'warning' | 'error'
}

export interface SidebarStats {
  strategies: number
  factors: number
  runningRuns: number
  runningTuning: number
  runningSim: number
}

interface Prefs {
  theme: ThemeMode
  fontSize: FontSizeMode
  upDown: UpDownMode
  sidebarCollapsed: boolean
  convListCollapsed: boolean
  convHeight: number
  watchlist: string[]
}

const PREFS_KEY = 'qa_v4_prefs'

const DEFAULT_PREFS: Prefs = {
  theme: 'light',
  fontSize: 'medium',
  upDown: 'red',
  sidebarCollapsed: false,
  convListCollapsed: false,
  convHeight: 236,
  watchlist: ['600519.SH', '000001.SZ', '510300.SH', '159915.SZ', 'RB'],
}

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) }
  } catch {}
  return { ...DEFAULT_PREFS }
}

export function applyPrefsToDom(prefs: Prefs) {
  const root = document.documentElement
  const effective =
    prefs.theme === 'system'
      ? window.matchMedia?.('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : prefs.theme
  const isDark = effective === 'dark' || effective === 'tiktok'
  root.setAttribute('data-theme', effective)
  root.setAttribute('data-color-scheme', isDark ? 'dark' : 'light')
  root.setAttribute('data-font-size', prefs.fontSize)
  root.setAttribute('data-updown', prefs.upDown || 'red')
}

const initialPrefs = loadPrefs()
applyPrefsToDom(initialPrefs)

export function hasMenu(user: UserInfo | null, key: string): boolean {
  if (!user) return false
  if (user.role === 'admin') return true
  if (!user.menus) return key !== 'admin'
  return user.menus.includes(key)
}

interface AppState {
  token: string | null
  user: UserInfo | null
  prefs: Prefs
  conversations: Conversation[]
  activeConvId: string | null
  unreadCount: number
  wallet: WalletInfo | null
  sidebarStats: SidebarStats
  prefillPrompt: string | null
  toasts: ToastMsg[]
  notifOpen: boolean
  walletOpen: boolean
  accountOpen: boolean
  cmdOpen: boolean

  setAuth: (token: string | null, user: UserInfo | null) => void
  refreshMe: () => Promise<void>
  logout: () => void
  updatePrefs: (partial: Partial<Prefs>) => void
  toggleWatchlist: (symbol: string) => boolean
  setPrefillPrompt: (text: string | null) => void
  fetchConversations: () => Promise<void>
  setActiveConvId: (id: string | null) => void
  fetchGlobalStatus: () => Promise<void>
  pushToast: (t: Omit<ToastMsg, 'id'>) => void
  dismissToast: (id: string) => void
  setNotifOpen: (v: boolean) => void
  setWalletOpen: (v: boolean) => void
  setAccountOpen: (v: boolean) => void
  setCmdOpen: (v: boolean) => void
}

export const useAppStore = create<AppState>((set, get) => ({
  token: getToken(),
  user: getStoredUser(),
  prefs: initialPrefs,
  conversations: [],
  activeConvId: null,
  unreadCount: 0,
  wallet: null,
  sidebarStats: { strategies: 0, factors: 0, runningRuns: 0, runningTuning: 0, runningSim: 0 },
  prefillPrompt: null,
  toasts: [],
  notifOpen: false,
  walletOpen: false,
  accountOpen: false,
  cmdOpen: false,

  setAuth: (token, user) => {
    setAuthStorage(token, user)
    set({ token, user })
  },

  refreshMe: async () => {
    const token = get().token
    if (!token) return
    try {
      const res = await apiRequest<{ user: UserInfo }>('/auth/me')
      if (res?.user) {
        setAuthStorage(token, res.user)
        set({ user: res.user })
      }
    } catch (err: any) {
      if (err?.code === 40101 || err?.code === 40301) {
        get().logout()
      }
    }
  },

  logout: () => {
    setAuthStorage(null, null)
    set({
      token: null,
      user: null,
      conversations: [],
      activeConvId: null,
      wallet: null,
      unreadCount: 0,
      sidebarStats: { strategies: 0, factors: 0, runningRuns: 0, runningTuning: 0, runningSim: 0 },
    })
  },

  updatePrefs: (partial) => {
    const next = { ...get().prefs, ...partial }
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next))
    } catch {}
    applyPrefsToDom(next)
    set({ prefs: next })
  },

  toggleWatchlist: (symbol) => {
    const cur = get().prefs.watchlist || []
    const exists = cur.includes(symbol)
    const nextList = exists ? cur.filter((s) => s !== symbol) : [symbol, ...cur]
    get().updatePrefs({ watchlist: nextList })
    return !exists
  },

  setPrefillPrompt: (text) => set({ prefillPrompt: text }),

  fetchConversations: async () => {
    if (!get().token) return
    try {
      const res = await apiRequest<{ items: Conversation[] }>('/chat/conversations?limit=50')
      const items = res.items || []
      set((s) => ({
        conversations: items,
        activeConvId: s.activeConvId && items.some((c) => c.id === s.activeConvId) ? s.activeConvId : s.activeConvId,
      }))
    } catch {}
  },

  setActiveConvId: (id) => set({ activeConvId: id }),

  fetchGlobalStatus: async () => {
    if (!get().token) return
    try {
      const [msgSum, wallet, stratRes, facRes, simRes] = await Promise.all([
        apiRequest<{ unreadCount: number }>(`${MSG_PREFIX}/summary`, { rawPath: true }).catch(() => ({ unreadCount: 0 })),
        apiRequest<WalletInfo>(`${WALLET_PREFIX}/myWallet`, { rawPath: true }).catch(() => null),
        apiRequest<{ total?: number; items?: any[] }>('/strategy/page?limit=50').catch(() => ({ total: 0, items: [] })),
        apiRequest<{ total?: number; items?: any[] }>('/factor/page?limit=50').catch(() => ({ total: 0, items: [] })),
        apiRequest<{ items?: { status?: string }[] }>('/simulation-accounts?limit=20').catch(() => ({ items: [] })),
      ])
      const sItems = stratRes?.items || []
      const fItems = facRes?.items || []
      const simItems = simRes?.items || []
      const runningRuns = sItems.filter((s: any) => s.last_run?.status === 'running' || s.last_run_summary?.status === 'running').length
      const runningSim = simItems.filter((a: any) => (a.trading_status || a.status) === 'running').length
      set({
        unreadCount: msgSum?.unreadCount || 0,
        wallet,
        sidebarStats: {
          strategies: stratRes?.total ?? sItems.length,
          factors: facRes?.total ?? fItems.length,
          runningRuns,
          runningTuning: 0,
          runningSim,
        },
      })
    } catch {}
  },

  pushToast: (t) => {
    const id = 't-' + Date.now() + Math.random().toString(36).slice(2, 6)
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }))
    setTimeout(() => get().dismissToast(id), 3600)
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
  setNotifOpen: (v) => set({ notifOpen: v }),
  setWalletOpen: (v) => set({ walletOpen: v }),
  setAccountOpen: (v) => set({ accountOpen: v }),
  setCmdOpen: (v) => set({ cmdOpen: v }),
}))

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (useAppStore.getState().prefs.theme === 'system') {
      applyPrefsToDom(useAppStore.getState().prefs)
    }
  })
}
