import { useEffect, useState } from 'react'
import { Check, Monitor, Moon, Sun, Type } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import type { ThemeMode } from '@/lib/prefs'
import type { Wallet } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ErrorPane, LoadingPane } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'

const THEMES: { value: ThemeMode; label: string; desc: string; icon: typeof Sun }[] = [
  { value: 'system', label: '跟随系统', desc: '自动匹配浏览器外观', icon: Monitor },
  { value: 'light', label: '亮色', desc: '浅色工作区', icon: Sun },
  { value: 'dark', label: '暗色', desc: '深色工作区', icon: Moon },
]

const FONT_SIZES: { value: 'sm' | 'md' | 'lg'; label: string; sample: string }[] = [
  { value: 'sm', label: '小', sample: 'Aa 12px' },
  { value: 'md', label: '中（默认）', sample: 'Aa 14px' },
  { value: 'lg', label: '大', sample: 'Aa 15.5px' },
]

export default function SettingsPage() {
  const [defaultApproval, setDefaultApproval] = useState<'ask' | 'auto'>(
    () => (localStorage.getItem('qa.approval') as 'ask' | 'auto' | null) ?? 'ask',
  )
  const theme = useApp((s) => s.theme)
  const fontSize = useApp((s) => s.fontSize)
  const setTheme = useApp((s) => s.setTheme)
  const setFontSize = useApp((s) => s.setFontSize)
  const user = useApp((s) => s.user)
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [walletError, setWalletError] = useState<unknown>(null)

  useEffect(() => {
    setWalletError(null)
    api
      .get<Wallet>('/pandaApi/userWallet/myWallet')
      .then(setWallet)
      .catch(setWalletError)
  }, [])

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader title="设置" description="偏好仅作用于本工作台（浏览器本地存储），不会修改主站账户设置；选择后立即生效并记住。" />

      {/* 主题 */}
      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-[14px] font-semibold text-ink">主题</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {THEMES.map((t) => (
            <button
              key={t.value}
              onClick={() => setTheme(t.value)}
              aria-pressed={theme === t.value}
              className={cn(
                'flex items-center gap-3 rounded-xl border p-3.5 text-left transition-all',
                theme === t.value ? 'border-accent bg-accent-tint/60' : 'border-line hover:border-accent/40 hover:bg-surface-2',
              )}
            >
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', theme === t.value ? 'bg-accent text-white' : 'bg-surface-3 text-muted')}>
                <t.icon size={17} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                  {t.label}
                  {theme === t.value && <Check size={13} className="text-accent" />}
                </span>
                <span className="block text-xs text-muted">{t.desc}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* 阅读字号 */}
      <section className="mt-4 rounded-2xl border border-line bg-surface p-5">
        <h2 className="flex items-center gap-1.5 text-[14px] font-semibold text-ink">
          <Type size={15} /> 阅读字号
        </h2>
        <p className="mt-1 text-xs text-muted">适用于工作台和研究页面。</p>
        <div className="mt-3 inline-flex rounded-xl bg-surface-3/60 p-1">
          {FONT_SIZES.map((f) => (
            <button
              key={f.value}
              onClick={() => setFontSize(f.value)}
              aria-pressed={fontSize === f.value}
              className={cn(
                'flex items-center gap-2 rounded-lg px-4 py-2 text-[13px] font-medium transition-colors',
                fontSize === f.value ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink',
              )}
            >
              {f.label}
              <span className="tnum text-[10px] opacity-60">{f.sample}</span>
            </button>
          ))}
        </div>
      </section>

      {/* 默认执行权限 */}
      <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-5">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">默认执行权限</h2>
          <p className="mt-1 text-xs text-muted">决定对话发起任务时是否先确认。</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {([
            ['ask', '执行前确认'],
            ['auto', '自动运行演示'],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              onClick={() => {
                localStorage.setItem('qa.approval', value)
                setDefaultApproval(value)
                toast.success(`已设为「${label}」`)
              }}
              aria-pressed={defaultApproval === value}
              className={cn(
                'rounded-lg border px-3.5 py-2 text-[13px] font-medium transition-colors',
                defaultApproval === value ? 'border-accent text-accent' : 'border-line text-muted hover:text-ink',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* 算力 */}
      <section className="mt-4 rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-[14px] font-semibold text-ink">算力</h2>
        {walletError ? (
          <div className="mt-2">
            <ErrorPane error={walletError} onRetry={() => api.get<Wallet>('/pandaApi/userWallet/myWallet').then(setWallet).catch(setWalletError)} />
          </div>
        ) : !wallet ? (
          <LoadingPane />
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              <span className="tnum rounded-xl bg-accent-tint px-4 py-2 text-[18px] font-bold text-accent-strong">
                {wallet.computingPower.toLocaleString()}
              </span>
              <Badge variant="outline">回测 50 / 分析 30 / 调优 20 每候选 / LLM 5 每次</Badge>
              {wallet.debt > 0 && <Badge variant="bad">欠费 {wallet.debt}</Badge>}
            </div>
            <dl className="mt-3 grid gap-1.5 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
              {[
                ['充值余额', wallet.rechargeBalance],
                ['赠送余额', wallet.giftBalance],
                ['订阅余额', wallet.subscriptionBalance],
                ['可用余额', wallet.freeBalance],
              ].map(([label, v]) => (
                <div key={label as string} className="flex items-center justify-between rounded-lg bg-surface-2 px-3 py-2">
                  <dt className="text-muted">{label as string}</dt>
                  <dd className="tnum font-medium text-ink">{Number(v).toLocaleString()}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </section>

      {/* 账户 */}
      <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-5">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">账户</h2>
          <p className="mt-1 text-[13px] text-muted">当前登录：{user?.username ?? '—'}</p>
        </div>
        <Button
          variant="outline"
          onClick={() => {
            useApp.getState().logout()
            toast.info('已退出登录')
          }}
        >
          退出登录
        </Button>
      </section>

      <p className="mt-4 pb-2 text-center text-[11px] text-muted/60">
        QuantAstral · 数据为确定性合成行情（SYNTHETIC-v2），仅用于研究演示，不构成投资建议
      </p>
    </div>
  )
}
