import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "./App";
import { applyFontSize, resolveTheme, usePrefs } from "./state/prefs";

beforeEach(() => {
  localStorage.clear();
  usePrefs.setState({ theme: "system", fontSize: "medium" });
});

describe("偏好设置", () => {
  it("选择主题与字号即时生效并持久化，切换路由后仍保留", async () => {
    render(<App />);
    await userEvent.click(screen.getByTestId("nav-settings"));

    // 即时生效：暗色 + 大字号
    await userEvent.click(screen.getByText("暗色").closest("label")!);
    await userEvent.click(screen.getByText("大（16px）").closest("label")!);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.fontSize).toBe("16px");

    // 切换页面后保留
    await userEvent.click(screen.getByText("quant astral")); // 回首页占位
    applyFontSize(usePrefs.getState().fontSize);
    expect(document.documentElement.style.fontSize).toBe("16px");
    expect(localStorage.getItem("qa_theme")).toBe("dark");
    expect(localStorage.getItem("qa_font_size")).toBe("large");
  });

  it("system 主题跟随浏览器", async () => {
    const { __setSystemDark } = await import("./test/setup");
    __setSystemDark(true);
    expect(resolveTheme("system")).toBe("dark");
    __setSystemDark(false);
    expect(resolveTheme("system")).toBe("light");
    expect(resolveTheme("light")).toBe("light");
    expect(resolveTheme("dark")).toBe("dark");
  });
});
