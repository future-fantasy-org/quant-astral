/*
 * 设置 —— 对齐 prototype/sol-6.2/app.js pages.settings：.setting-line 行 + .settings-options 分段按钮。
 * 主题（跟随系统/亮色/暗色）：实际生效值写 store.setTheme（persist 持久化）；
 *   「跟随系统」选择本身存 localStorage('qa-theme-mode')，进入本页时解析并跟随系统外观变化
 *   （store ThemeMode 仅有 light|dark，由本页负责解析——不改 store，保持 A 队友契约）。
 * 阅读字号 小/中/大 → store.setFontSize（html[data-size]=13/14/16px，即时生效）。
 * 默认执行权限 执行前确认/自动运行演示 → store.setDefaultApproval（ask|auto）。
 */
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { useAppStore, type ApprovalMode, type FontSize, type ThemeMode } from '@/store/app'
import { Card } from '@/components/ui/card'

type ThemeChoice = 'system' | ThemeMode
const THEME_LS_KEY = 'qa-theme-mode'

const THEME_OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '亮色' },
  { value: 'dark', label: '暗色' },
]

const SIZE_OPTIONS: FontSize[] = ['小', '中', '大']

const APPROVAL_OPTIONS: { value: ApprovalMode; label: string; hint: string }[] = [
  { value: 'ask', label: '执行前确认', hint: '对话发起的运行先经审批卡片确认' },
  { value: 'auto', label: '自动运行演示', hint: '演示环境下自动执行研究步骤' },
]

function systemTheme(): ThemeMode {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** 原型 .settings-options：分段按钮组，active = accent 边框 + accent 文字 */
function OptionGroup<T extends string>({
  value,
  options,
  onSelect,
  ariaLabel,
}: {
  value: T
  options: { value: T; label: string; hint?: string }[]
  onSelect: (value: T) => void
  ariaLabel: string
}) {
  return (
    <div className="flex flex-wrap gap-2.5" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.hint}
          aria-pressed={value === option.value}
          onClick={() => onSelect(option.value)}
          className={cn(
            'inline-flex min-h-[34px] cursor-pointer items-center rounded-lg border border-line bg-paper px-2.5 py-1.5 font-semibold hover:bg-soft',
            value === option.value ? 'border-accent text-accent' : 'text-ink',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export default function SettingsPage() {
  const theme = useAppStore((s) => s.theme)
  const setTheme = useAppStore((s) => s.setTheme)
  const fontSize = useAppStore((s) => s.fontSize)
  const setFontSize = useAppStore((s) => s.setFontSize)
  const defaultApproval = useAppStore((s) => s.defaultApproval)
  const setDefaultApproval = useAppStore((s) => s.setDefaultApproval)

  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_LS_KEY) : null
    return saved === 'system' ? 'system' : saved === 'dark' || saved === 'light' ? saved : theme
  })

  // 跟随系统：进入页面即解析一次，并在系统外观变化时实时跟随
  useEffect(() => {
    if (themeChoice !== 'system') return
    setTheme(systemTheme())
    if (!window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setTheme(systemTheme())
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [themeChoice, setTheme])

  const chooseTheme = (choice: ThemeChoice) => {
    setThemeChoice(choice)
    localStorage.setItem(THEME_LS_KEY, choice)
    setTheme(choice === 'system' ? systemTheme() : choice)
  }

  return (
    <article className="page h-full overflow-auto rounded-panel border border-line bg-paper">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-[25px] pt-[23px] pb-[19px]">
        <div>
          <h1>设置</h1>
          <p className="mt-1 text-muted">工作台显示与默认运行权限</p>
        </div>
      </header>

      <div className="grid gap-3.5 px-[25px] py-[21px]">
        <Card className="grid gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2>主题</h2>
              <p className="text-muted">界面配色跟随系统或固定明暗。</p>
            </div>
            <OptionGroup
              ariaLabel="主题"
              value={themeChoice}
              options={THEME_OPTIONS}
              onSelect={chooseTheme}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2>阅读字号</h2>
              <p className="text-muted">适用于工作台和研究页面。</p>
            </div>
            <OptionGroup
              ariaLabel="阅读字号"
              value={fontSize}
              options={SIZE_OPTIONS.map((s) => ({ value: s, label: s }))}
              onSelect={setFontSize}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2>默认执行权限</h2>
              <p className="text-muted">决定对话发起任务时是否先确认。</p>
            </div>
            <OptionGroup
              ariaLabel="默认执行权限"
              value={defaultApproval}
              options={APPROVAL_OPTIONS}
              onSelect={setDefaultApproval}
            />
          </div>
        </Card>
      </div>
    </article>
  )
}
