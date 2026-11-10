import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
        <Route path="/factors/:id/runs/:runId" element={<FactorResultPage />} />
      </Routes>
    </MemoryRouter>
  );
}

function succeededStockRun() {
  return {
    id: "run-abc",
    factor_id: 5,
    market: "stock",
    status: "succeeded",
    progress: 100,
    error: null,
    code: "rank(delta(close, 5))",
    code_type: "formula",
    parameters: { adjustment_cycle: 5, group_number: 5 },
    factor_data: {
      ic_mean: 0.1, rank_ic_mean: 0.08, icir: 0.5, rank_icir: 0.4,
      ic_std: 0.2, ic_count: 20, units: { ic_mean: "相关系数" },
    },
    group_return: [{ group: 1, cumulative_return: 0.02 }],
    last_date_top_factor: [{ ts: "20241231", symbol: "600000.SH", factor_value: 1.2 }],
    return_chart: {
      group_curve: [{ ts: "20240101", group_1: 0.0 }, { ts: "20240102", group_1: 0.01 }],
      long_short_curve: [{ ts: "20240101", long_short: 0.0 }],
    },
    ic_charts: {
      ic_series: [{ ts: "20240101", ic: 0.1, rank_ic: 0.08 }],
      ic_distribution: [{ bucket: 0, count: 5 }],
      ic_decay: [{ lag: 1, ic_mean: 0.05 }],
      ic_autocorr: 0.1,
    },
  };
}

describe("FactorResultPage 转策略", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedPage.mockResolvedValue({
      items: [], total: 0, has_more: false, next_offset: null,
    });
    mockedFetch.mockImplementation(async (path: string) => {
      if (path.includes("/factor-runs/")) return succeededStockRun() as never;
      if (path.includes("/to-strategy"))
        return { strategy_id: 42, conversation_id: 9 } as never;
      throw new Error(`unexpected path ${path}`);
    });
  });

  it("渲染股票表单字段并提交转策略", async () => {
    renderAt("/factors/5/runs/run-abc");
    await waitFor(() => expect(screen.getByTestId("to-strategy-btn")).toBeInTheDocument());
    await userEvent.click(screen.getByTestId("to-strategy-btn"));

    const modal = screen.getByTestId("to-strategy-modal");
    expect(modal).toBeInTheDocument();
    // 股票配置字段完整呈现
    for (const key of [
      "strategy_name", "stock_pool", "period_start", "period_end", "init_cash",
      "factor_direction", "adjustment_cycle", "top_n", "weight_method",
      "position_per_stock", "switch_buffer", "min_hold_days", "take_profit",
      "stop_loss", "exclude_st",
    ]) {
      expect(screen.getByTestId(`field-${key}`)).toBeInTheDocument();
    }

    await userEvent.type(screen.getByTestId("field-strategy_name").querySelector("input")!, "动量选股");
    await userEvent.click(screen.getByTestId("to-strategy-submit"));

    await waitFor(() => expect(screen.getByTestId("to-strategy-success")).toBeInTheDocument());
    const call = mockedFetch.mock.calls.find((c) => String(c[0]).includes("to-strategy"))!;
    const body = JSON.parse(call[1]!.body as string);
    expect(body.strategy_name).toBe("动量选股");
    expect(body.weight_method).toBe("equal");
    expect(body.exclude_st).toBe(false);
    expect(screen.getByText("策略已入库，请检查代码并另行运行回测。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看策略详情" })).toHaveAttribute("href", "/strategies/42");
  });

  it("期货因子展示期货配置字段（hold_count/lots_per_symbol）", async () => {
    mockedFetch.mockImplementation(async () =>
      ({ ...succeededStockRun(), market: "futures" }) as never
    );
    renderAt("/factors/5/runs/run-abc");
    await waitFor(() => expect(screen.getByTestId("to-strategy-btn")).toBeInTheDocument());
    await userEvent.click(screen.getByTestId("to-strategy-btn"));
    expect(screen.getByTestId("field-hold_count")).toBeInTheDocument();
    expect(screen.getByTestId("field-lots_per_symbol")).toBeInTheDocument();
    expect(screen.queryByTestId("field-top_n")).not.toBeInTheDocument();
    expect(screen.queryByTestId("field-exclude_st")).not.toBeInTheDocument();
  });
});
