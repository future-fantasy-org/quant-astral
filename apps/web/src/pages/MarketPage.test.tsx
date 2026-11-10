import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarketPage } from "./MarketPage";
import { apiFetch, apiPage } from "../api/client";
import { mergeBars, type Bar } from "../state/kline";

vi.mock("../api/client", () => ({
  apiFetch: vi.fn(),
  apiPage: vi.fn(),
  apiDownload: vi.fn(),
  ApiClientError: class ApiClientError extends Error {},
}));

const mockedFetch = vi.mocked(apiFetch);
const mockedPage = vi.mocked(apiPage);

function envelope<T>(data: T) {
  return Promise.resolve(data);
}

function bar(ts: string, close = 10): Bar {
  return { ts, open: close - 1, high: close + 1, low: close - 2, close, volume: 100, amount: 1000 };
}

const INSTRUMENTS = [
  { symbol: "600000.SH", name: "浦发银行", trading_code: "600000", exchange: "SSE", asset_type: "stock", market: "stock" },
  { symbol: "510300.SH", name: "沪深300ETF", trading_code: "510300", exchange: "SSE", asset_type: "etf", market: "stock" },
];

function setupKlineResponses() {
  const page1 = {
    market: "stock",
    symbol: "600000.SH",
    period: "1d",
    bars: ["20240101", "20240102", "20240103", "20240104", "20240105"].map(bar),
    has_more: true,
    next_before: "20240101",
    gaps: ["20240315"],
    data_available: true,
  };
  // 第二页与第一页重叠：20240101-20240103 重复
  const page2 = {
    market: "stock",
    symbol: "600000.SH",
    period: "1d",
    bars: ["20240101", "20240102", "20240103", "20231229", "20231228"].map(bar),
    has_more: false,
    next_before: null,
    gaps: ["20240315"],
    data_available: true,
  };
  let klineCalls = 0;
  mockedFetch.mockImplementation((path: string) => {
    const p = String(path);
    if (p.startsWith("/market/klines?") && !p.includes("updates") && !p.includes("intraday")) {
      klineCalls += 1;
      return envelope(klineCalls === 1 ? page1 : page2);
    }
    if (p.startsWith("/market/snapshot")) {
      return envelope({
        symbol: "600000.SH", name: "浦发银行", trading_day: "20240105", last: 10,
        change: 0.1, change_pct: 1, open: 9, high: 11, low: 8, prev_close: 9.9,
        volume: 100, amount: 1000,
      });
    }
    if (p.startsWith("/market/context")) {
      return envelope({
        data_time: "20240105150000", partial: false,
        groups: { risk: [{ title: "波动率提示", detail: "偏高", level: "medium" }] },
      });
    }
    if (p.startsWith("/market/close-quote")) {
      return envelope({
        trading_day: "20240105", quote_time: "20240105150000", depth: 5,
        bids: [{ level: 1, price: 9.9, volume: 100 }],
        asks: [{ level: 1, price: 10.1, volume: 100 }],
      });
    }
    if (p.startsWith("/market/intraday")) {
      return envelope({ trading_day: "20240105", data_time: "202401051500", prev_close: 9.9, bars: [] });
    }
    return Promise.reject(new Error(`unexpected fetch ${p}`));
  });
}

function renderPage() {
  return render(<MarketPage />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedPage.mockResolvedValue({ items: INSTRUMENTS, total: 2, has_more: false, next_offset: null });
});

describe("MarketPage", () => {
  it("K 线翻页合并去重：两页重叠 ts 渲染唯一", async () => {
    setupKlineResponses();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId("inst-600000.SH"));
    await waitFor(() => {
      expect(screen.getAllByTestId(/candle-/)).toHaveLength(5);
    });
    await user.click(screen.getByTestId("load-more"));
    await waitFor(() => {
      // 合并去重后唯一 bar 数 = 7（重叠 3 根不重复渲染）
      expect(screen.getAllByTestId(/candle-/)).toHaveLength(7);
    });
    const tss = screen.getAllByTestId(/candle-/).map((el) => el.getAttribute("data-ts"));
    expect(new Set(tss).size).toBe(tss.length);
  });

  it("缺口日不渲染 K 线并显示断开提示", async () => {
    setupKlineResponses();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId("inst-600000.SH"));
    expect(await screen.findByTestId("gap-hint")).toHaveTextContent("20240315");
    const tss = screen.getAllByTestId(/candle-/).map((el) => el.getAttribute("data-ts"));
    expect(tss).not.toContain("20240315");
  });

  it("绘图以数据坐标存储（ts/price），切换标的后清空（水平线不保留）", async () => {
    setupKlineResponses();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId("inst-600000.SH"));
    await waitFor(() => expect(screen.getAllByTestId(/candle-/)).toHaveLength(5));

    await user.click(screen.getByTestId("tool-hline"));
    const chart = screen.getByTestId("kline-chart");
    chart.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 300, clientY: 100 }));
    const drawing = await screen.findByTestId("drawing");
    // 存储的是数据坐标而非像素
    expect(drawing.getAttribute("data-ts")).toMatch(/^\d{8}$/);
    expect(Number(drawing.getAttribute("data-price"))).not.toBeNaN();

    // 切换标的后绘图清空
    await user.click(screen.getByTestId("inst-510300.SH"));
    await waitFor(() => {
      expect(screen.queryByTestId("drawing")).toBeNull();
    });
  });

  it("纯函数 mergeBars：同 ts 覆盖 + 升序", () => {
    const a = [bar("20240102", 10), bar("20240101", 9)];
    const b = [bar("20240101", 11), bar("20240103", 12)];
    const merged = mergeBars(a, b);
    expect(merged.map((x) => x.ts)).toEqual(["20240101", "20240102", "20240103"]);
    expect(merged[0].close).toBe(11); // 新数据覆盖
  });
});
