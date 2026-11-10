import { useState } from "react";
import { FONT_SIZE_PX, usePrefs, type FontSize, type ThemePref } from "../state/prefs";

const THEMES: { value: ThemePref; label: string }[] = [
  { value: "system", label: "跟随浏览器" },
  { value: "light", label: "亮色" },
  { value: "dark", label: "暗色" },
];

const SIZES: FontSize[] = ["small", "medium", "large"];
const SIZE_LABELS: Record<FontSize, string> = {
  small: "小",
  medium: "中",
  large: "大",
};

/** 偏好设置：选择即时生效，切换页面后仍保留。 */
export function SettingsPage() {
  const { theme, fontSize, setTheme, setFontSize } = usePrefs();
  const [saved, setSaved] = useState(false);

  const change = (fn: () => void) => {
    fn();
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1500);
  };

  return (
    <div className="settings" data-testid="settings-page">
      <h2>偏好设置</h2>
      <section>
        <h3>主题</h3>
        {THEMES.map((t) => (
          <label key={t.value}>
            <input
              type="radio"
              name="theme"
              checked={theme === t.value}
              onChange={() => change(() => setTheme(t.value))}
            />
            {t.label}
          </label>
        ))}
      </section>
      <section>
        <h3>字号</h3>
        {SIZES.map((s) => (
          <label key={s}>
            <input
              type="radio"
              name="font-size"
              checked={fontSize === s}
              onChange={() => change(() => setFontSize(s))}
            />
            {SIZE_LABELS[s]}（{FONT_SIZE_PX[s]}）
          </label>
        ))}
      </section>
      {saved && <span role="status">已生效</span>}
    </div>
  );
}
