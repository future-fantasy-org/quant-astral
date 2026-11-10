import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";

// jsdom 未实现 matchMedia：按 query 参数返回受控结果
const listeners: ((e: MediaQueryListEvent) => void)[] = [];
let systemDark = false;

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("dark") ? systemDark : false,
    media: query,
    onchange: null,
    addEventListener: (_t: string, l: (e: MediaQueryListEvent) => void) =>
      listeners.push(l),
    removeEventListener: (_t: string, l: (e: MediaQueryListEvent) => void) => {
      const i = listeners.indexOf(l);
      if (i >= 0) listeners.splice(i, 1);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

export function __setSystemDark(v: boolean) {
  systemDark = v;
}

// 登录态全局 stub：默认所有既有页面测试处于登录态（dev token）。
// 登录/登出流程测试用 localStorage.removeItem(TOKEN_KEY) 精确退出登录。
const nativeClear = Storage.prototype.clear;
Storage.prototype.clear = function (this: Storage) {
  nativeClear.call(this);
  this.setItem("qa_token", "dev");
};

beforeEach(() => {
  localStorage.setItem("qa_token", "dev");
});

afterEach(() => {
  document.documentElement.dataset.theme = "";
  document.documentElement.style.fontSize = "";
  vi.restoreAllMocks();
});

