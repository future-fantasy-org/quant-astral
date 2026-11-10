import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RunHistoryPage } from "./RunHistoryPage";
import { apiPage } from "../api/client";

vi.mock("../api/client", () => ({
  apiFetch: vi.fn(),
  apiPage: vi.fn(),
  ApiClientError: class ApiClientError extends Error {},
}));

const mockedPage = vi.mocked(apiPage);

function page<T>(items: T[], total = items.length) {
  return { items, total, has_more: false, next_offset: null };
}

beforeEach(() => {
  vi.clearAllMocks();
});

function renderHistory() {
  return render(
    <MemoryRouter initialEntries={["/history"]}>
      <RunHistoryPage />
    </MemoryRouter>
  );
}

describe("RunHistoryPage", () => {
  it("两级分页：资产列表 → 选中加载运行列表", async () => {
    mockedPage.mockImplementation((path: string) => {
      if (path.startsWith("/run-history/strategies/page")) {
        return Promise.resolve(
          page([{ id: 7, name: "双均线", market: "stock", run_count: 2, last_run_at: "2026-01-01T00:00:00" }])
        );
      }
      if (path.startsWith("/run-history/strategy-runs/page")) {
        return Promise.resolve(
          page([
            { id: "run-1", status: "succeeded", market: "stock", created_at: "2026-01-01T00:00:00" },
            { id: "run-2", status: "failed", market: "stock", created_at: "2026-01-02T00:00:00" },
          ])
        );
      }
      return Promise.resolve(page([]));
    });
    renderHistory();
    const row = await screen.findByTestId("asset-row-7");
    expect(row.textContent).toContain("双均线");
    expect(row.textContent).toContain("2");
    await userEvent.click(row);
    const runsTable = await screen.findByTestId("runs-table");
    expect(runsTable.textContent).toContain("run-1");
    expect(runsTable.textContent).toContain("failed");
    const link = screen.getByTestId("run-link-run-1");
    expect(link.getAttribute("href")).toContain("/strategies/7/runs/run-1");
  });

  it("切换到因子页签使用因子接口与因子结果链接", async () => {
    mockedPage.mockImplementation((path: string) => {
      if (path.startsWith("/run-history/factors/page")) {
        return Promise.resolve(
          page([{ id: 3, name: "动量", market: "stock", run_count: 1, last_run_at: null }])
        );
      }
      if (path.startsWith("/run-history/factor-runs/page")) {
        return Promise.resolve(
          page([{ id: "fr-9", status: "succeeded", market: "stock", created_at: "2026-01-01T00:00:00" }])
        );
      }
      return Promise.resolve(page([]));
    });
    renderHistory();
    await userEvent.click(screen.getByTestId("tab-factor"));
    const row = await screen.findByTestId("asset-row-3");
    await userEvent.click(row);
    const link = await screen.findByTestId("run-link-fr-9");
    expect(link.getAttribute("href")).toContain("/factors/3/runs/fr-9");
    expect(mockedPage).toHaveBeenCalledWith(
      expect.stringContaining("/run-history/factor-runs/page"),
      expect.objectContaining({ factor_id: 3 })
    );
  });
});
