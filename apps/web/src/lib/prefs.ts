export type ThemeMode = 'system' | 'light' | 'dark'
export type FontSize = 'sm' | 'md' | 'lg'

const THEME_KEY = 'qa.theme'
const FONT_KEY = 'qa.fontsize'

export function applyTheme(mode: ThemeMode) {
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}

export function loadPrefs(): { theme: ThemeMode; fontSize: FontSize } {
  const theme = (localStorage.getItem(THEME_KEY) as ThemeMode | null) ?? 'system'
  const fontSize = (localStorage.getItem(FONT_KEY) as FontSize | null) ?? 'md'
  applyTheme(theme)
  document.documentElement.dataset.fontsize = fontSize
  return { theme, fontSize }
}

export function saveTheme(mode: ThemeMode) {
  localStorage.setItem(THEME_KEY, mode)
  applyTheme(mode)
}

export function saveFontSize(size: FontSize) {
  localStorage.setItem(FONT_KEY, size)
  document.documentElement.dataset.fontsize = size
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  const stored = localStorage.getItem(THEME_KEY) as ThemeMode | null
  if ((stored ?? 'system') === 'system') applyTheme('system')
})
