import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SimulationDetailPage } from "./SimulationDetailPage";
import { apiFetch, apiFetchFull } from "../api/client";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    apiFetch: vi.fn(),
    apiFetchFull: vi.fn(),
    apiDownloadFull: vi.fn(),
    apiPage: vi.fn(),
    ApiClientError: actual["ApiClientError"],
  };
});

const mockedFetch = vi.mocked(apiFetch);
const mockedFull = vi.mocked(apiFetchFull);

const binding = {
  id: 5,
  name: "仿真一号",
  strategy_id: 1,
  strategy_name: "双均线",
  version_id: 11,
  version_number: 1,
  market: "stock",
  init_cash: 1000000,
  status: "running",
  error: null,
  audit: [],
};

const tradeInfo = {
  simulationAccountId: 5,
  market: "stock",
  accountName: "仿真一号",
  strategyName: "双均线",
  status: "running",
  errorMessage: null,
};

const stockFunds = {
  availableFunds: 900000,
  frozenCapital: 0,
  marketValue: 100000,
  totalProfit: 2000,
  totalCommission: 30,
  netValue: 1.002,
  t1SellableMarketValue: 100000,
  equity: 1002000,
};

const futuresFunds = {
  availableFunds: 800000,
  margin: 200000,
  marginRatio: 0.2,
  contractLeverage: 1.8,
  longMarketValue: 1000000,
  shortMarketValue: 0,
  netExposureRatio: 0.8,
  holdingPnl: 5000,
  equity: 1005000,
};

const emptyPage = { items: [], total: 0, has_more: false, next_offset: null };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/simulations/5"]}>
      <Routes>
        <Route path="/simulations/:id" element={<SimulationDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedFetch.mockImplementation(async (path: string) => {
    if (String(path).includes("/simulation-accounts/5")) return binding as never;
    return emptyPage as never;
  });
  mockedFull.mockImplementation(async (path: string) => {
    const p = String(path);
    if (p.endsWith("/funds")) return stockFunds as never;
    if (p.endsWith("/")) return tradeInfo as never;
    if (p.includes("/positions")) return { items: [], total: 0 } as never;
    if (p.includes("/orders")) return { items: [], total: 0 } as never;
    if (p.includes("/curves/minute"))
      return { items: [{ time: "202501020930", equity: 1001000 }], tradeDay: "20250102" } as never;
    if (p.includes("/performance"))
      return {
        range: "inception",
        totalReturn: 0.002,
        annualReturn: 0.05,
        sharpe: 1.2,
        sortino: 1.5,
        calmar: 2.0,
        maxDrawdown: 1000,
        maxDrawdownRate: 0.001,
        netValue: 1.002,
        insufficiency: [],
        curve: [],
        monthly: [],
        attribution: [],
      } as never;
    if (p.includes("/source-code")) return { code: "def run(ctx):...", versionId: 11 } as never;
    return { items: [], total: 0 } as never;
  });
});

describe("SimulationDetailPage", () => {
  it("股票账户渲染股票资金字段集", async () => {
    renderPage();
    expect(await screen.findByTestId("funds-stock")).toBeInTheDocument();
    expect(screen.getByTestId("funds-stock")).toHaveTextContent("可卖市值（T+1）");
    expect(screen.queryByTestId("funds-futures")).not.toBeInTheDocument();
  });

  it("期货账户渲染期货资金字段集（保证金/杠杆/敞口）", async () => {
    mockedFetch.mockImplementation(async (path: string) => {
      if (String(path).includes("/simulation-accounts/5"))
        return { ...binding, market: "futures" } as never;
      return emptyPage as never;
    });
    mockedFull.mockImplementation(async (path: string) => {
      const p = String(path);
      if (p.endsWith("/funds")) return futuresFunds as never;
      if (p.endsWith("/"))
        return { ...tradeInfo, market: "futures" } as never;
      return { items: [], total: 0 } as never;
    });
    renderPage();
    const card = await screen.findByTestId("funds-futures");
    expect(card).toHaveTextContent("保证金占用率");
    expect(card).toHaveTextContent("杠杆倍数");
    expect(card).toHaveTextContent("净敞口率");
    expect(screen.queryByTestId("funds-stock")).not.toBeInTheDocument();
  });

  it("交易侧不可用显示「状态未知」，不用绑定记录推测运行状态", async () => {
    mockedFull.mockImplementation(async (path: string) => {
      if (String(path).endsWith("/")) throw new Error("trade side unavailable");
      return { items: [], total: 0 } as never;
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("detail-status")).toHaveTextContent("状态未知"));
    expect(screen.getByTestId("detail-status")).toHaveTextContent("交易侧暂不可用");
  });

  it("交易侧返回 unknown 状态显示「状态未知」", async () => {
    mockedFull.mockImplementation(async (path: string) => {
      const p = String(path);
      if (p.endsWith("/"))
        return { ...tradeInfo, status: "unknown", errorMessage: "运行器异常" } as never;
      if (p.endsWith("/funds")) return stockFunds as never;
      return { items: [], total: 0 } as never;
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("detail-status")).toHaveTextContent("状态未知"));
  });
});
