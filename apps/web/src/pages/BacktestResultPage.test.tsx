import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BacktestResultPage } from "./BacktestResultPage";
import { FactorResultPage } from "./FactorResultPage";
import { apiFetch, apiPage } from "../api/client";

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    apiFetch: vi.fn(),
    apiPage: vi.fn(),
  };
});

const mockedFetch = vi.mocked(apiFetch);
const mockedPage = vi.mocked(apiPage);

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/strategies/:id/runs/:runId" element={<BacktestResultPage />} />
        <Route path="/factors/:id/runs/:runId" element={<FactorResultPage />} />
      </Routes>
    </MemoryRouter>
  );
}

function succeededRun() {
  return {
    id: "run-abc",
    strategy_id: 7,
    status: "succeeded",
    progress: 100,
    error: null,
    cancel_requested: false,
    code: "def run(ctx):...",
    parameters: { init_balance: 1000000, period_start: "20230101" },
    equity: [
      { ts: "20240101", equity: 1000000 },
      { ts: "20240102", equity: 1010000 },
    ],
    trades: [
      { ts: "20240102", symbol: "600000.SH", side: "buy", offset: "open", price: 10, qty: 100, fee: 1, reason: "" },
    ],
    account_summary: { trade_count: 1 },
    symbol_performance: [
      { symbol: "600000.SH", direction: "long", realized: 100, unrealized: 0, fee: 1, net: 99 },
    ],
    log: "20240102 成交",
    metrics: {
      total_return: 0.01,
      annual_return: null,
      max_drawdown: 0,
      max_drawdown_rate: 0,
      sharpe: null,
      sortino: null,
      calmar: null,
      trade_count: 1,
      benchmark_return: null,
      final_equity: 1010000,
    },
    benchmark: [
      { ts: "20240101", close: 3000 },
      { ts: "20240102", close: 3010 },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedPage.mockResolvedValue({ items: [], total: 0, has_more: false, next_offset: null });
});

describe("BacktestResultPage", () => {
  it("指标 None 显示「—」而非 0", async () => {
    mockedFetch.mockResolvedValue(succeededRun());
    renderAt("/strategies/7/runs/run-abc");
    await waitFor(() => screen.getByTestId("metrics"));
    expect(screen.getByTestId("metric-年化收益").textContent).toContain("—");
    expect(screen.getByTestId("metric-夏普").textContent).toContain("—");
    expect(screen.getByTestId("metric-总收益").textContent).not.toContain("—");
  });

  it("失败运行显示状态与错误，不展示零值明细", async () => {
    mockedFetch.mockResolvedValue({
      ...succeededRun(),
      status: "failed",
      error: "策略代码执行失败: boom",
      equity: [],
      trades: [],
      metrics: {},
    });
    renderAt("/strategies/7/runs/run-abc");
    const banner = await waitFor(() => screen.getByTestId("run-status-banner"));
    expect(banner.textContent).toContain("失败");
    expect(banner.textContent).toContain("boom");
    expect(screen.queryByTestId("metrics")).toBeNull();
    expect(screen.queryByTestId("trades-table")).toBeNull();
  });

  it("导出链接带运行 id", async () => {
    mockedFetch.mockResolvedValue(succeededRun());
    renderAt("/strategies/7/runs/run-abc");
    const csv = await screen.findByTestId("export-csv");
    const pdf = await screen.findByTestId("export-pdf");
    expect(csv.getAttribute("href")).toContain("run-abc");
    expect(csv.getAttribute("href")).toContain("trades/export.csv");
    expect(pdf.getAttribute("href")).toContain(`strategy-runs/run-abc/report.pdf`);
  });

  it("交易表搜索与分页（前端实现）", async () => {
    const run = succeededRun();
    run.trades = Array.from({ length: 15 }, (_, i) => ({
      ts: `2024010${(i % 9) + 1}`,
      symbol: i < 10 ? "600000.SH" : "000001.SZ",
      side: "buy",
      offset: "open",
      price: 10,
      qty: 100,
      fee: 1,
      reason: "",
    }));
    mockedFetch.mockResolvedValue(run);
    renderAt("/strategies/7/runs/run-abc");
    await waitFor(() => screen.getByTestId("trades-table"));
    expect(screen.getByTestId("trades-pagination").textContent).toContain("共 15 条");
    await userEvent.type(screen.getByTestId("trades-search"), "SZ");
    await waitFor(() => expect(screen.getByTestId("trades-pagination").textContent).toContain("共 5 条"));
  });
});

describe("FactorResultPage", () => {
  it("IC 指标卡 None →「—」，展示分组与最新因子值", async () => {
    mockedFetch.mockResolvedValue({
      id: "fr-1",
      factor_id: 5,
      status: "succeeded",
      progress: 100,
      error: null,
      code: "rank(delta(close,5))",
      code_type: "formula",
      parameters: { adjustment_cycle: 5, group_number: 5 },
      factor_data: { ic_mean: null, rank_ic_mean: 0.03, icir: null, rank_icir: null, ic_std: null, ic_count: 10, units: {} },
      group_return: [
        { group: 1, cumulative_return: 0.05 },
        { group: 2, cumulative_return: 0.01 },
      ],
      last_date_top_factor: [{ ts: "20241230", symbol: "600000.SH", factor_value: 0.9 }],
      return_chart: { group_curve: [], long_short_curve: [] },
      ic_charts: { ic_series: [], ic_distribution: [], ic_decay: [], ic_autocorr: null },
    });
    renderAt("/factors/5/runs/fr-1");
    await waitFor(() => screen.getByTestId("metrics"));
    expect(screen.getByTestId("metric-IC均值").textContent).toContain("—");
    expect(screen.getByTestId("metric-RankIC").textContent).not.toContain("—");
    expect(screen.getByTestId("group-return-table")).toBeInTheDocument();
    expect(screen.getByTestId("top-factor-table")).toBeInTheDocument();
  });

  it("失败运行显示状态而非零值明细", async () => {
    mockedFetch.mockResolvedValue({
      id: "fr-2",
      factor_id: 5,
      status: "cancelled",
      progress: 50,
      error: null,
      code: "",
      code_type: "formula",
      parameters: {},
      factor_data: null,
      group_return: [],
      last_date_top_factor: [],
      return_chart: null,
      ic_charts: null,
    });
    renderAt("/factors/5/runs/fr-2");
    const banner = await screen.findByTestId("run-status-banner");
    expect(banner.textContent).toContain("取消");
    expect(screen.queryByTestId("metrics")).toBeNull();
  });
});
