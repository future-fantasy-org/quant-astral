import { create } from 'zustand'
import { getToken, getStoredUser, clearAuth } from '@/lib/api'
import { loadPrefs, saveTheme, saveFontSize, type ThemeMode, type FontSize } from '@/lib/prefs'

interface AppState {
  token: string | null
  user: { id: string; username: string } | null
  theme: ThemeMode
  fontSize: FontSize
  unread: number
  sidebarCollapsed: boolean
  activeConversationId: string | null
  activeStrategyId: string | null
  activeFactorId: string | null
  conversationsVersion: number
  composerSeed: { text: string; id: number } | null
  init: () => void
  login: (token: string, user: { id: string; username: string }) => void
  logout: () => void
  setTheme: (t: ThemeMode) => void
  setFontSize: (f: FontSize) => void
  setUnread: (n: number) => void
  toggleSidebar: () => void
  setActiveConversation: (id: string | null) => void
  setActiveStrategy: (id: string | null) => void
  setActiveFactor: (id: string | null) => void
  bumpConversations: () => void
  setComposerSeed: (text: string) => void
  clearComposerSeed: () => void
}

const prefs = typeof window !== 'undefined' ? loadPrefs() : { theme: 'system' as ThemeMode, fontSize: 'md' as FontSize }

export const useApp = create<AppState>((set) => ({
  token: typeof window !== 'undefined' ? getToken() : null,
  user: typeof window !== 'undefined' ? getStoredUser() : null,
  theme: prefs.theme,
  fontSize: prefs.fontSize,
  unread: 0,
  sidebarCollapsed: false,
  activeConversationId: null,
  activeStrategyId: null,
  activeFactorId: null,
  conversationsVersion: 0,
  composerSeed: null,
  init: () => {
    const p = loadPrefs()
    set({ theme: p.theme, fontSize: p.fontSize, token: getToken(), user: getStoredUser() })
  },
  login: (token, user) => set({ token, user }),
  logout: () => {
    clearAuth()
    set({ token: null, user: null })
  },
  setTheme: (t) => {
    saveTheme(t)
    set({ theme: t })
  },
  setFontSize: (f) => {
    saveFontSize(f)
    set({ fontSize: f })
  },
  setUnread: (n) => set({ unread: n }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setActiveConversation: (id) => set({ activeConversationId: id }),
  setActiveStrategy: (id) => set({ activeStrategyId: id }),
  setActiveFactor: (id) => set({ activeFactorId: id }),
  bumpConversations: () => set((s) => ({ conversationsVersion: s.conversationsVersion + 1 })),
  setComposerSeed: (text) => set({ composerSeed: { text, id: Date.now() } }),
  clearComposerSeed: () => set({ composerSeed: null }),
}))
