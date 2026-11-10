/** 偏好设置：主题（跟随浏览器/亮/暗）与字号（小/中/大），即时生效并持久化。
 * 作用域为 quant-astral 工作台，不改变主站账户设置。
 */
import { create } from "zustand";

export type ThemePref = "system" | "light" | "dark";
export type FontSize = "small" | "medium" | "large";

export const FONT_SIZE_PX: Record<FontSize, string> = {
  small: "13px",
  medium: "14px",
  large: "16px",
};

interface PrefsState {
  theme: ThemePref;
  fontSize: FontSize;
  setTheme: (t: ThemePref) => void;
  setFontSize: (f: FontSize) => void;
}

function load<T extends string>(key: string, fallback: T): T {
  const v = localStorage.getItem(key);
  return v === "light" || v === "dark" || v === "system" || v === "small" || v === "medium" || v === "large"
    ? (v as T)
    : fallback;
}

export const usePrefs = create<PrefsState>((set) => ({
  theme: load("qa_theme", "system"),
  fontSize: load("qa_font_size", "medium"),
  setTheme: (theme) => {
    localStorage.setItem("qa_theme", theme);
    set({ theme });
    applyTheme(theme);
  },
  setFontSize: (fontSize) => {
    localStorage.setItem("qa_font_size", fontSize);
    set({ fontSize });
    applyFontSize(fontSize);
  },
}));

export function resolveTheme(theme: ThemePref): "light" | "dark" {
  if (theme !== "system") return theme;
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function applyTheme(theme: ThemePref) {
  document.documentElement.dataset.theme = resolveTheme(theme);
}

export function applyFontSize(fontSize: FontSize) {
  document.documentElement.style.fontSize = FONT_SIZE_PX[fontSize];
}

/** 应用启动与页面切换后调用：从持久化偏好恢复展示状态。 */
export function initPrefs() {
  const { theme, fontSize } = usePrefs.getState();
  applyTheme(theme);
  applyFontSize(fontSize);
}
