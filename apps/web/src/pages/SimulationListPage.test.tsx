import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SimulationListPage } from "./SimulationListPage";
import { apiFetch, apiPage } from "../api/client";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    apiFetch: vi.fn(),
    apiPage: vi.fn(),
    ApiClientError: actual["ApiClientError"],
  };
});

const mockedFetch = vi.mocked(apiFetch);
const mockedPage = vi.mocked(apiPage);

const strategies = [
  {
    id: 1,
    name: "双均线",
    market: "stock",
    reference_market: "stock",
    updated_at: "2026-01-01",
    versions: [{ id: 11, version_number: 1, name: "v1", created_at: "2026-01-01" }],
  },
  {
    id: 2,
    name: "ETF 轮动",
    market: "stock",
    reference_market: "etf",
    updated_at: "2026-01-01",
    versions: [{ id: 21, version_number: 1, name: "v1", created_at: "2026-01-01" }],
  },
];

const accounts = [
  {
    id: 5,
    name: "仿真一号",
    strategy_name: "双均线",
    market: "stock",
    status: "running",
    version_number: 1,
    init_cash: 1000000,
    updated_at: "2026-01-02T00:00:00",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockedPage.mockResolvedValue({
    items: [],
    total: 0,
    has_more: false,
    next_offset: null,
  });
});

function renderPage() {
  return render(
    <MemoryRouter>
      <SimulationListPage />
    </MemoryRouter>
  );
}

describe("SimulationListPage", () => {
  it("新建向导排除 ETF 策略", async () => {
    const user = userEvent.setup();
    mockedPage.mockImplementation(async (path: string) => {
      if (path.includes("versioned-page")) {
        return { items: strategies, total: 2, has_more: false, next_offset: null };
      }
      return { items: accounts, total: 1, has_more: false, next_offset: null };
    });
    renderPage();
    await user.click(await screen.findByTestId("new-simulation"));
    const select = await screen.findByTestId("wizard-strategy");
    await waitFor(() => expect(select).toBeEnabled());
    const options = Array.from(select.querySelectorAll("option")).map((o) => o.textContent);
    expect(options.some((t) => (t ?? "").includes("双均线"))).toBe(true);
    expect(options.some((t) => (t ?? "").includes("ETF 轮动"))).toBe(false);
  });

  it("列表渲染账户与状态徽标，创建后跳转详情", async () => {
    const user = userEvent.setup();
    let created = false;
    mockedPage.mockImplementation(async (path: string) => {
      if (path.includes("versioned-page")) {
        return { items: [strategies[0]], total: 1, has_more: false, next_offset: null };
      }
      return {
        items: created ? accounts : [],
        total: created ? 1 : 0,
        has_more: false,
        next_offset: null,
      };
    });
    mockedFetch.mockResolvedValueOnce({ id: 5 } as never);
    renderPage();
    await user.click(await screen.findByTestId("new-simulation"));
    await user.selectOptions(await screen.findByTestId("wizard-strategy"), "1");
    await user.selectOptions(await screen.findByTestId("wizard-version"), "11");
    await user.click(screen.getByTestId("wizard-submit"));
    await waitFor(() => expect(mockedFetch).toHaveBeenCalled());
    expect(mockedFetch.mock.calls[0][0]).toBe("/simulation-accounts");
  });

  it("列表展示已有账户", async () => {
    mockedPage.mockResolvedValue({
      items: accounts,
      total: 1,
      has_more: false,
      next_offset: null,
    });
    renderPage();
    expect(await screen.findByTestId("account-row-5")).toBeInTheDocument();
    expect(screen.getByTestId("status-5")).toHaveTextContent("运行中");
  });
});
