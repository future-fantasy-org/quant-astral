/*
 * 全局应用状态（zustand + persist）。
 * B/C/D 队友按下面字段读写；改会话相关数据后 bump conversationsVersion 让侧栏刷新。
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { AuthUser } from '@/types/api'

export type ThemeMode = 'light' | 'dark'
export type FontSize = '小' | '中' | '大'
/** 对话默认执行权限：ask=执行前确认，auto=自动运行（契约 approval_mode） */
export type ApprovalMode = 'ask' | 'auto'

/** 跨页预填消息：行情页「带入对话」等场景 */
export interface ComposerSeed {
  text: string
  /** 变更戳：seed 内容相同时靠 stamp 触发一次预填 */
  stamp: number
}

export interface AppState {
  // ---- 认证 ----
  token: string | null
  user: AuthUser | null
  login: (token: string, user: AuthUser) => void
  logout: () => void

  // ---- 偏好（设置页 D 队友写；此处为唯一事实来源） ----
  theme: ThemeMode
  setTheme: (theme: ThemeMode) => void
  fontSize: FontSize
  setFontSize: (size: FontSize) => void
  /** 对话输入器「权限」下拉的默认值 */
  defaultApproval: ApprovalMode
  setDefaultApproval: (mode: ApprovalMode) => void
  /** 上次选用的模型 id（null=用后端默认/列表第一个） */
  modelPreference: string | null
  setModelPreference: (model: string | null) => void
  /** 上次选用的思考等级 low|medium|high（null=用后端默认） */
  effortPreference: string | null
  setEffortPreference: (effort: string | null) => void
  /** 侧栏收起为图标栏 */
  navCollapsed: boolean
  setNavCollapsed: (collapsed: boolean) => void

  // ---- 工作台 ----
  /** 当前会话（null = 空白态，发首条消息时自动建会话） */
  activeConversationId: string | null
  setActiveConversation: (id: string | null) => void
  /** 跨页预填消息 */
  composerSeed: ComposerSeed | null
  seedComposer: (text: string) => void
  clearComposerSeed: () => void

  // ---- 全局角标 ----
  unreadCount: number
  setUnreadCount: (n: number) => void
  /** 算力余额（userWallet.myWallet.computingPower），null=未加载 */
  credits: number | null
  setCredits: (n: number | null) => void

  // ---- 数据版本号：bump 后侧栏/AppShell 重新拉取 ----
  conversationsVersion: number
  bumpConversations: () => void
}

function applyHtmlState(state: { theme: ThemeMode; fontSize: FontSize }) {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = state.theme
  document.documentElement.dataset.size = state.fontSize
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      login: (token, user) => set({ token, user }),
      logout: () =>
        set({ token: null, user: null, activeConversationId: null, unreadCount: 0, credits: null }),

      theme: 'light',
      setTheme: (theme) => {
        applyHtmlState({ theme, fontSize: useAppStore.getState().fontSize })
        set({ theme })
      },
      fontSize: '中',
      setFontSize: (fontSize) => {
        applyHtmlState({ theme: useAppStore.getState().theme, fontSize })
        set({ fontSize })
      },
      defaultApproval: 'ask',
      setDefaultApproval: (defaultApproval) => set({ defaultApproval }),
      modelPreference: null,
      setModelPreference: (modelPreference) => set({ modelPreference }),
      effortPreference: null,
      setEffortPreference: (effortPreference) => set({ effortPreference }),
      navCollapsed: false,
      setNavCollapsed: (navCollapsed) => set({ navCollapsed }),

      activeConversationId: null,
      setActiveConversation: (id) => set({ activeConversationId: id }),
      composerSeed: null,
      seedComposer: (text) => set({ composerSeed: { text, stamp: Date.now() } }),
      clearComposerSeed: () => set({ composerSeed: null }),

      unreadCount: 0,
      setUnreadCount: (unreadCount) => set({ unreadCount }),
      credits: null,
      setCredits: (credits) => set({ credits }),

      conversationsVersion: 0,
      bumpConversations: () =>
        set((s) => ({ conversationsVersion: s.conversationsVersion + 1 })),
    }),
    {
      name: 'qa-app',
      partialize: (s) => ({
        token: s.token,
        user: s.user,
        theme: s.theme,
        fontSize: s.fontSize,
        defaultApproval: s.defaultApproval,
        modelPreference: s.modelPreference,
        effortPreference: s.effortPreference,
        navCollapsed: s.navCollapsed,
        activeConversationId: s.activeConversationId,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) applyHtmlState(state)
      },
    },
  ),
)

// 首次加载同步 html data-*
applyHtmlState(useAppStore.getState())
