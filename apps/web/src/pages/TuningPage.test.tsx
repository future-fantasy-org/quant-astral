import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TuningPage } from "./TuningPage";
import { apiFetch, apiPage } from "../api/client";

vi.mock("../api/client", () => ({
  apiFetch: vi.fn(),
  apiPage: vi.fn(),
  ApiClientError: class ApiClientError extends Error {
    code: string;
    constructor(code: string, message: string, _traceId = "", _status = 0) {
      super(message);
      this.code = code;
    }
  },
}));

const mockedFetch = vi.mocked(apiFetch);
const mockedPage = vi.mocked(apiPage);

const strategyItem = {
  strategy_id: 7,
  strategy_name: "双均线",
  market: "stock",
  last_run_at: "2026-01-01T00:00:00",
  task_count: 1,
};

const task = {
  id: "t-1",
  strategy_id: 7,
  objective: "annual_return",
  status: "completed",
  total_candidates: 2,
  completed_count: 2,
  failed_count: 0,
  cancelled_count: 0,
  best_run_id: "r-2",
  baseline_run_id: "r-0",
  warnings: ["参数 window 未在代码中引用，调优可能无效"],
  created_at: "2026-01-01T00:00:00",
  finished_at: "2026-01-01T01:00:00",
};

const candidates = [
  {
    run_id: "r-0",
    candidate_params: {},
    effective_strategy_params: { fast: 5 },
    is_baseline: true,
    status: "succeeded",
    objective_value: 0.1,
    metrics: { annual_return: 0.1, max_drawdown: -1000 },
    equity: [
      { ts: "20230101", equity: 1000000 },
      { ts: "20230102", equity: 1010000 },
    ],
    error: null,
    applied_at: null,
  },
  {
    run_id: "r-2",
    candidate_params: { fast: 10 },
    effective_strategy_params: { fast: 10 },
    is_baseline: false,
    status: "succeeded",
    objective_value: 0.2,
    metrics: { annual_return: 0.2, max_drawdown: -800 },
    equity: [
      { ts: "20230101", equity: 1000000 },
      { ts: "20230102", equity: 1020000 },
    ],
    error: null,
    applied_at: null,
  },
];

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/tunings"]}>
      <TuningPage />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedPage.mockResolvedValue({
    items: [strategyItem],
    total: 1,
    has_more: false,
    next_offset: null,
  });
  mockedFetch.mockImplementation(async (path: string) => {
    if (path === "/strategy/7/parameter-tunings") return [task];
    if (path === "/strategy-parameter-tunings/t-1") return { ...task, candidates };
    return {};
  });
});

describe("TuningPage", () => {
  it("策略聚合列表 → 任务列表 → 详情渲染候选表与最佳标记", async () => {
    renderPage();
    await waitFor(() => screen.getByTestId("tuning-strategy-7"));
    await userEvent.click(screen.getByTestId("tuning-strategy-7"));
    await waitFor(() => screen.getByTestId("tuning-task-t-1"));
    await userEvent.click(screen.getByTestId("tuning-task-t-1"));
    await waitFor(() => screen.getByTestId("candidate-table"));
    // warnings 渲染
    expect(screen.getByTestId("tuning-warnings").textContent).toContain("未在代码中引用");
    // 最佳标记与净值 SVG
    expect(screen.getByTestId("best-marker")).toBeTruthy();
    expect(screen.getByTestId("equity-overlay")).toBeTruthy();
    expect(screen.getByTestId("candidate-r-2").textContent).toContain("0.2");
  });

  it("应用按钮弹出确认框，文案明确覆盖 STRATEGY_PARAMS 且需保存版本", async () => {
    renderPage();
    await waitFor(() => screen.getByTestId("tuning-strategy-7"));
    await userEvent.click(screen.getByTestId("tuning-strategy-7"));
    await userEvent.click(await screen.findByTestId("tuning-task-t-1"));
    const applyButtons = await screen.findAllByText("应用");
    await userEvent.click(applyButtons[applyButtons.length - 1]);
    const dialog = await screen.findByTestId("apply-confirm");
    expect(dialog.textContent).toContain("覆盖");
    expect(dialog.textContent).toContain("保存版本");
    mockedFetch.mockResolvedValueOnce({ requires_version_save: true });
    await userEvent.click(screen.getByTestId("apply-confirm-btn"));
    await waitFor(() =>
      expect(mockedFetch).toHaveBeenCalledWith(
        "/strategy-parameter-tunings/t-1/runs/r-2/apply",
        expect.objectContaining({ method: "POST" })
      )
    );
  });

  it("运行中的任务显示取消按钮", async () => {
    mockedFetch.mockImplementation(async (path: string) => {
      if (path === "/strategy/7/parameter-tunings")
        return [{ ...task, status: "running", completed_count: 0 }];
      if (path === "/strategy-parameter-tunings/t-1")
        return { ...task, status: "running", completed_count: 0, candidates };
      return {};
    });
    renderPage();
    await waitFor(() => screen.getByTestId("tuning-strategy-7"));
    await userEvent.click(screen.getByTestId("tuning-strategy-7"));
    const cancelBtn = await screen.findByText("取消");
    mockedFetch.mockResolvedValueOnce({ status: "cancelled" });
    await userEvent.click(cancelBtn);
    await waitFor(() =>
      expect(mockedFetch).toHaveBeenCalledWith(
        "/strategy-parameter-tunings/t-1/cancel",
        expect.objectContaining({ method: "POST" })
      )
    );
  });
});
