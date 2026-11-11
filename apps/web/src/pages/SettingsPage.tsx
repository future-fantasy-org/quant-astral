// 设置页：主题（跟随系统/亮色/暗色）与字号（小/中/大），即时生效并持久化
import { useStore } from '../stores/createStore';
import { prefsActions, prefsStore, type FontSizePref, type ThemePref } from '../stores/prefs';
import { PageHeader } from '../components/common';

const THEME_OPTIONS: { value: ThemePref; label: string; desc: string }[] = [
  { value: 'system', label: '跟随系统', desc: '随操作系统亮暗自动切换' },
  { value: 'light', label: '亮色', desc: '浅色工作区' },
  { value: 'dark', label: '暗色', desc: '深色低亮度主题' },
];

const FONT_OPTIONS: { value: FontSizePref; label: string }[] = [
  { value: 'sm', label: '小' },
  { value: 'md', label: '中' },
  { value: 'lg', label: '大' },
];

export function SettingsPage() {
  const { theme, fontSize } = useStore(prefsStore);

  return (
    <div className="qa-page" style={{ maxWidth: 720 }}>
      <PageHeader title="设置" desc="偏好仅作用于本工作台，即时生效并在此浏览器中记住，不影响主站账户设置。" />

      <section className="qa-card qa-card-pad" style={{ marginBottom: 20 }} aria-label="主题设置">
        <h2 style={{ fontSize: 'var(--qa-fs-title)', marginBottom: 12 }}>主题</h2>
        <div
          role="radiogroup"
          aria-label="主题选择"
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}
        >
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              role="radio"
              aria-checked={theme === opt.value}
              className={`qa-theme-card ${theme === opt.value ? 'qa-theme-card--active' : ''}`}
              onClick={() => prefsActions.setTheme(opt.value)}
            >
              <span className="qa-row" style={{ justifyContent: 'space-between', width: '100%' }}>
                <strong>{opt.label}</strong>
                {theme === opt.value && <span aria-hidden="true">✓</span>}
              </span>
              <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{opt.desc}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="qa-card qa-card-pad" aria-label="字号设置">
        <h2 style={{ fontSize: 'var(--qa-fs-title)', marginBottom: 12 }}>字号</h2>
        <div role="radiogroup" aria-label="字号选择" className="qa-row">
          {FONT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              role="radio"
              aria-checked={fontSize === opt.value}
              className={`qa-btn ${fontSize === opt.value ? 'qa-btn--primary' : ''}`}
              onClick={() => prefsActions.setFontSize(opt.value)}
            >
              {opt.label}
              {fontSize === opt.value && <span aria-hidden="true"> ✓</span>}
            </button>
          ))}
        </div>
        <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)', marginTop: 12 }}>
          字号作用于工作台正文与代码编辑器；预览文字：策略净值 1,234.56（+3.21%）。
        </p>
      </section>
    </div>
  );
}
