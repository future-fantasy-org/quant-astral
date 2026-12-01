import React from 'react'
import { useAppStore, type FontSizeMode, type ThemeMode, type UpDownMode } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Card } from '@/components/ui/primitives'
import { cn } from '@/lib/utils'

export function SettingsPage() {
  const { prefs, updatePrefs, pushToast } = useAppStore()

  const miniPreview = (bg: string, sb: string, card: string, accent: string, bar2: string, dark = false) => (
    <div
      className="h-18 rounded-lg overflow-hidden flex"
      style={{ background: bg, border: `1px solid ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.09)'}` }}
    >
      <div
        className="w-[28%] p-2 flex flex-col gap-1.5"
        style={{ background: sb, borderRight: `1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'}` }}
      >
        <div className="h-1.5 w-3/4 rounded" style={{ background: accent }} />
        <div className="h-1 w-3/5 rounded" style={{ background: dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.14)' }} />
        <div className="h-1 w-2/3 rounded" style={{ background: dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.1)' }} />
      </div>
      <div className="flex-1 p-2 flex flex-col gap-1.5">
        <div
          className="h-3.5 rounded"
          style={{ background: card, border: `1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'}` }}
        />
        <div
          className="flex-1 rounded p-1.5 flex items-end gap-1"
          style={{ background: card, border: `1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'}` }}
        >
          <div className="flex-1 h-[42%] rounded-xs" style={{ background: accent, opacity: 0.7 }} />
          <div className="flex-1 h-[72%] rounded-xs" style={{ background: accent }} />
          <div className="flex-1 h-[34%] rounded-xs" style={{ background: bar2 }} />
          <div className="flex-1 h-[88%] rounded-xs" style={{ background: accent }} />
        </div>
      </div>
    </div>
  )

  const themes: { id: ThemeMode; title: string; tag: string; desc: string; preview: React.ReactNode }[] = [
    {
      id: 'light',
      title: 'Atelier 暖白',
      tag: '亮色',
      desc: '暖白纸面与深墨靛蓝，默认研究主题',
      preview: miniPreview('#F6F5F0', '#EEECE5', '#FFFFFF', '#3148A2', '#C63F30'),
    },
    {
      id: 'dark',
      title: 'Obsidian 深墨',
      tag: '暗色',
      desc: '低眩光石墨深底与琥珀金主线，适合夜间盯盘',
      preview: miniPreview('#0D0F14', '#11141B', '#151922', '#6E85F7', '#E0A654', true),
    },
    {
      id: 'claude',
      title: 'Claude 暖陶',
      tag: '亮色',
      desc: '羊皮纸底色配陶土橙主色，温润人文阅读感',
      preview: miniPreview('#FAF9F5', '#F5F4EE', '#FFFFFF', '#C96442', '#3D3929'),
    },
    {
      id: 'apple',
      title: 'Apple 极简',
      tag: '亮色',
      desc: 'HIG 纯净银灰与 System Blue，克制通透',
      preview: miniPreview('#FFFFFF', '#F2F2F7', '#F7F7FA', '#007AFF', '#34C759'),
    },
    {
      id: 'vercel',
      title: 'Vercel 黑白',
      tag: '亮色',
      desc: '高对比极简黑白与锐利发丝线，开发者审美',
      preview: miniPreview('#FFFFFF', '#FAFAFA', '#FFFFFF', '#121212', '#0070F3'),
    },
    {
      id: 'volcengine',
      title: '火山云蓝',
      tag: '亮色',
      desc: '清爽云端灰白配原力蓝，企业级数据终端质感',
      preview: miniPreview('#FFFFFF', '#F4F6F9', '#F7F9FB', '#1664FF', '#0FC6C2'),
    },
    {
      id: 'golden',
      title: 'Golden Time 鎏金',
      tag: '暖色',
      desc: '复古奶油纸页配鎏金黄铜，沉静私行研报风',
      preview: miniPreview('#FBF9F4', '#F4EFE4', '#FFFFFF', '#8C6226', '#2B6E68'),
    },
    {
      id: 'tiktok',
      title: 'TikTok 霓夜',
      tag: '暗色',
      desc: '极夜纯黑配霓虹绯红与冰蓝，高对比赛博风',
      preview: miniPreview('#0B0B10', '#11121A', '#161823', '#FE2C55', '#25F4EE', true),
    },
    {
      id: 'system',
      title: '跟随浏览器系统',
      tag: '自动',
      desc: '自动匹配操作系统浅色或深色外观并实时切换',
      preview: (
        <div
          className="h-18 rounded-lg border border-border overflow-hidden flex"
          style={{ background: 'linear-gradient(120deg, #F6F5F0 50%, #0D0F14 50%)' }}
        >
          <div className="flex-1 flex items-center justify-center text-[#3148A2]">
            <Icon name="sun" size={18} />
          </div>
          <div className="flex-1 flex items-center justify-center text-[#E0A654]">
            <Icon name="moon" size={18} />
          </div>
        </div>
      ),
    },
  ]

  const fontSizes: { id: FontSizeMode; title: string; desc: string }[] = [
    { id: 'small', title: '小 · 紧凑信息密度', desc: '14.5px 基准缩放，适合高密度盘口与数据表' },
    { id: 'medium', title: '中 · 默认平衡（推荐）', desc: '16px 标准缩放（正文 13.5–14px，辅助 12px），与原型一致' },
    { id: 'large', title: '大 · 舒适长文阅读', desc: '17.5px 基准缩放，适合宽屏与演示' },
  ]

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      <header className="border-b border-border px-4 py-3.5 sm:px-7 sm:py-4.5 shrink-0">
        <div className="text-[10.5px] font-semibold tracking-[0.12em] uppercase text-muted-foreground">
          Workspace Preferences
        </div>
        <h1 className="text-lg sm:text-xl font-semibold tracking-tight mt-0.5">工作台偏好设置</h1>
        <p className="text-xs text-muted-foreground mt-1">
          个性化配置仅作用于当前 QuantAstral 量化研究工作台，选择即时生效并记住，不改变主站账户设置。
        </p>
      </header>

      <div className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-7 sm:py-6">
        <div className="mx-auto max-w-[900px] flex flex-col gap-4 sm:gap-5">
          <Card className="p-3.5 sm:p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Icon name="sun" size={15} /> 外观主题
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">同步覆盖导航、工作面卡片、代码语法色、ECharts 图表与弹层。</p>
              </div>
              <Badge variant="accent" className="shrink-0">即时生效</Badge>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-3.5">
              {themes.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    updatePrefs({ theme: t.id })
                    pushToast({ title: `已切换至「${t.title}」`, variant: 'success' })
                  }}
                  className={cn(
                    'text-left rounded-xl border p-3.5 flex flex-col gap-2 transition-all cursor-pointer bg-card',
                    prefs.theme === t.id ? 'border-primary ring-3 ring-primary/15' : 'border-border hover:border-foreground/20'
                  )}
                >
                  {t.preview}
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[0.8125rem] font-semibold whitespace-nowrap">{t.title}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {prefs.theme === t.id ? <Badge variant="accent">当前 · {t.tag}</Badge> : <Badge variant="neutral">{t.tag}</Badge>}
                    </div>
                  </div>
                  <p className="text-[11.5px] text-muted-foreground leading-relaxed">{t.desc}</p>
                </button>
              ))}
            </div>
          </Card>

          <Card className="p-3.5 sm:p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Icon name="trendUp" size={15} /> 涨跌配色方案
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">全局同步覆盖所有涨跌幅数字、收益曲线、月度热力图与 K 线红绿柱。</p>
              </div>
              <Badge variant="accent" className="shrink-0">全局联动</Badge>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {(
                [
                  {
                    id: 'red' as UpDownMode,
                    title: '红涨绿跌（A 股默认）',
                    desc: '正收益与上涨 K 线显示为红色，下跌与回撤显示为绿色',
                    upHex: '#C63F30',
                    downHex: '#0D7A51',
                  },
                  {
                    id: 'green' as UpDownMode,
                    title: '绿涨红跌（国际惯例）',
                    desc: '正收益与上涨 K 线显示为绿色，下跌与回撤显示为红色',
                    upHex: '#0D7A51',
                    downHex: '#C63F30',
                  },
                ]
              ).map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    updatePrefs({ upDown: u.id })
                    pushToast({ title: `已切换至「${u.title}」`, variant: 'success' })
                  }}
                  className={cn(
                    'text-left rounded-xl border p-3.5 flex flex-col gap-2 transition-all cursor-pointer bg-card',
                    prefs.upDown === u.id ? 'border-primary ring-3 ring-primary/15' : 'border-border hover:border-foreground/20'
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold">{u.title}</span>
                    {prefs.upDown === u.id && <Badge variant="accent">当前</Badge>}
                  </div>
                  <div className="flex items-center gap-3 font-mono tabular-nums text-xs font-semibold">
                    <span style={{ color: u.upHex }}>▲ +2.38%</span>
                    <span style={{ color: u.downHex }}>▼ -1.15%</span>
                  </div>
                  <p className="text-[11.5px] text-muted-foreground">{u.desc}</p>
                </button>
              ))}
            </div>
          </Card>

          <Card className="p-3.5 sm:p-5 flex flex-col gap-4">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Icon name="fileText" size={15} /> 工作台字号缩放
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">同步作用于正文、指标卡、数据表格与代码编辑器。</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {fontSizes.map((fs) => (
                <button
                  key={fs.id}
                  type="button"
                  onClick={() => {
                    updatePrefs({ fontSize: fs.id })
                    pushToast({ title: `字号已调整为「${fs.title}」`, variant: 'success' })
                  }}
                  className={cn(
                    'text-left rounded-xl border p-3.5 flex flex-col gap-1.5 transition-all cursor-pointer bg-card',
                    prefs.fontSize === fs.id ? 'border-primary ring-3 ring-primary/15' : 'border-border hover:border-foreground/20'
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold">{fs.title}</span>
                    {prefs.fontSize === fs.id && <Badge variant="accent">已选</Badge>}
                  </div>
                  <p className="text-[11.5px] text-muted-foreground">{fs.desc}</p>
                </button>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  )
}
