import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StrategyLibraryPage } from "./StrategyLibraryPage";
import { apiFetch, apiPage } from "../api/client";

vi.mock("../api/client", () => ({
  apiFetch: vi.fn(),
  apiPage: vi.fn(),
  ApiClientError: class ApiClientError extends Error {
    code: string;
    constructor(message: string) {
      super(message);
      this.code = "error";
    }
  },
}));

const mockedFetch = vi.mocked(apiFetch);
const mockedPage = vi.mocked(apiPage);

beforeEach(() => {
  vi.clearAllMocks();
  mockedPage.mockResolvedValue({ items: [], total: 0, has_more: false, next_offset: null });
});

function renderLib(kind: "strategy" | "factor" = "strategy") {
  return render(
    <MemoryRouter initialEntries={[`/${kind}s`]}>
      <StrategyLibraryPage kind={kind} />
    </MemoryRouter>
  );
}

describe("StrategyLibraryPage", () => {
  it("市场筛选调用正确的 query 参数", async () => {
    renderLib();
    await waitFor(() => expect(mockedPage).toHaveBeenCalled());
    expect(mockedPage.mock.calls[0][0]).toBe("/strategy/page");
    expect(mockedPage.mock.calls[0][1]).toMatchObject({ offset: 0 });

    await userEvent.click(screen.getByTestId("filter-futures"));
    await waitFor(() => expect(mockedPage).toHaveBeenCalledTimes(2));
    expect(mockedPage.mock.calls[1][1]).toMatchObject({ market: "futures" });

    // ETF 走 reference_market 筛选
    await userEvent.click(screen.getByTestId("filter-etf"));
    await waitFor(() => expect(mockedPage).toHaveBeenCalledTimes(3));
    expect(mockedPage.mock.calls[2][1]).toEqual({ offset: 0, limit: 50, reference_market: "etf" });
  });

  it("q 搜索触发带 q 参数的查询", async () => {
    renderLib();
    await waitFor(() => expect(mockedPage).toHaveBeenCalled());
    await userEvent.type(screen.getByTestId("search-input"), "均线");
    await userEvent.click(screen.getByTestId("search-btn"));
    await waitFor(() => expect(mockedPage).toHaveBeenCalledTimes(2));
    expect(mockedPage.mock.calls[1][1]).toMatchObject({ q: "均线" });
  });

  it("新建后 POST 并可进入创建流程", async () => {
    renderLib();
    await waitFor(() => screen.getByTestId("create-btn"));
    await userEvent.click(screen.getByTestId("create-btn"));
    expect(screen.getByTestId("create-modal")).toBeInTheDocument();
    await userEvent.type(screen.getByTestId("create-name"), "新策略");
    mockedFetch.mockResolvedValueOnce({ id: 42 });
    await userEvent.click(screen.getByTestId("create-submit"));
    await waitFor(() => expect(mockedFetch).toHaveBeenCalled());
    expect(mockedFetch.mock.calls[0][0]).toBe("/strategy");
    const init = mockedFetch.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body)).name).toBe("新策略");
  });

  it("因子库使用 /factor/page 路径", async () => {
    renderLib("factor");
    await waitFor(() => expect(mockedPage).toHaveBeenCalled());
    expect(mockedPage.mock.calls[0][0]).toBe("/factor/page");
  });
});
