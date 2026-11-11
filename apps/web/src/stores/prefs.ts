// 偏好设置：主题（system|light|dark）与字号（sm|md|lg），本地持久化，
// 即时作用于 html[data-theme] / html[data-fontsize]。契约 §8：不调用后端。
import { createStore } from './createStore';

export type ThemePref = 'system' | 'light' | 'dark';
export type FontSizePref = 'sm' | 'md' | 'lg';

interface PrefsState {
  theme: ThemePref;
  fontSize: FontSizePref;
  /** 侧栏收起状态（持久化，收起不重置会话选择） */
  sidebarCollapsed: boolean;
  /** 会话列表区域高度（px，拖动分隔线） */
  sessionsHeight: number;
  /** 对话产物面板宽度（px，拖动分隔线，持久化） */
  assetPanelWidth: number;
}

const PREFS_KEY = 'qa_prefs';
const DEFAULT_SESSIONS_HEIGHT = 280;
const MIN_SESSIONS_HEIGHT = 120;
const MAX_SESSIONS_HEIGHT = 640;
export const DEFAULT_ASSET_PANEL_WIDTH = 440;
const MIN_ASSET_PANEL_WIDTH = 300;
const MAX_ASSET_PANEL_WIDTH = 760;
export { DEFAULT_SESSIONS_HEIGHT, MIN_SESSIONS_HEIGHT, MAX_SESSIONS_HEIGHT };

function loadInitial(): PrefsState {
  const fallback: PrefsState = {
    theme: 'system',
    fontSize: 'md',
    sidebarCollapsed: false,
    sessionsHeight: DEFAULT_SESSIONS_HEIGHT,
    assetPanelWidth: DEFAULT_ASSET_PANEL_WIDTH,
  };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PrefsState>;
    return { ...fallback, ...parsed };
  } catch {
    return fallback;
  }
}

export const prefsStore = createStore<PrefsState>(loadInitial());

function systemPrefersDark(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

/** 解析生效主题 */
export function resolvedTheme(pref: ThemePref): 'light' | 'dark' {
  if (pref === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return pref;
}

/** 将偏好应用到 DOM；在入口与变化时调用 */
export function applyPrefsToDom(): void {
  const { theme, fontSize } = prefsStore.getState();
  document.documentElement.dataset.theme = resolvedTheme(theme);
  document.documentElement.dataset.fontsize = fontSize;
}

function persist(): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefsStore.getState()));
}

export const prefsActions = {
  setTheme(theme: ThemePref): void {
    prefsStore.setState({ theme });
    persist();
    applyPrefsToDom();
  },
  setFontSize(fontSize: FontSizePref): void {
    prefsStore.setState({ fontSize });
    persist();
    applyPrefsToDom();
  },
  toggleSidebar(): void {
    prefsStore.setState((p) => ({ sidebarCollapsed: !p.sidebarCollapsed }));
    persist();
  },
  setSessionsHeight(px: number): void {
    const clamped = Math.min(MAX_SESSIONS_HEIGHT, Math.max(MIN_SESSIONS_HEIGHT, px));
    prefsStore.setState({ sessionsHeight: clamped });
    persist();
  },
  setAssetPanelWidth(px: number): void {
    const clamped = Math.min(MAX_ASSET_PANEL_WIDTH, Math.max(MIN_ASSET_PANEL_WIDTH, px));
    prefsStore.setState({ assetPanelWidth: clamped });
    persist();
  },
};

// 跟随系统：主题变化时重新应用
if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (prefsStore.getState().theme === 'system') applyPrefsToDom();
  });
}
