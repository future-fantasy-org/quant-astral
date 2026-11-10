import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssetDetailPage } from "./AssetDetailPage";
import { ApiClientError, apiFetch, apiPage } from "../api/client";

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

function asset(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    kind: "factor",
    name: "动量因子",
    description: "",
    market: "stock",
    reference_market: null,
    code: "close / ref(close,1)",
    code_type: "formula",
    parameters: { backtest: {}, strategy: {} },
    revision: 1,
    created_at: "2026-01-01T00:00:00",
    updated_at: "2026-01-01T00:00:00",
    ...overrides,
  };
}

function renderDetail(kind: "factor" | "strategy") {
  return render(
    <MemoryRouter initialEntries={[`/${kind}s/7`]}>
      <Routes>
        <Route path="/:kind/:id" element={<AssetDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedFetch.mockResolvedValue(asset());
  mockedPage.mockResolvedValue({ items: [], total: 0, has_more: false, next_offset: null });
});

describe("AssetDetailPage", () => {
  it("因子类型切换不丢文本", async () => {
    renderDetail("factor");
    await waitFor(() => screen.getByTestId("code-editor"));
    const editor = screen.getByTestId("code-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("close / ref(close,1)");

    // 修改文本
    await userEvent.type(editor, "-1");
    expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toBe(
      "close / ref(close,1)-1"
    );

    // 切换类型到 python，文本仍在
    await userEvent.click(screen.getByLabelText("python"));
    expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toBe(
      "close / ref(close,1)-1"
    );

    // 切回 formula，文本仍在
    await userEvent.click(screen.getByLabelText("formula"));
    expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toBe(
      "close / ref(close,1)-1"
    );
  });

  it("校验按钮调用 validate-code 并展示错误", async () => {
    renderDetail("factor");
    await waitFor(() => screen.getByTestId("validate-btn"));
    mockedFetch.mockResolvedValueOnce({
      ok: false,
      errors: [{ category: "syntax", message: "表达式语法错误: x", line: 1 }],
      code_hash: "abcdef0123456789",
    });
    await userEvent.click(screen.getByTestId("validate-btn"));
    await waitFor(() => screen.getByTestId("validation-errors"));
    expect(mockedFetch).toHaveBeenCalledWith(
      "/factor/validate-code",
      expect.objectContaining({ method: "POST" })
    );
    expect(screen.getByTestId("validation-errors").textContent).toContain("表达式语法错误");
  });

  it("保存携带 revision，冲突时展示冲突提示", async () => {
    renderDetail("factor");
    await waitFor(() => screen.getByTestId("save-btn"));
    mockedFetch.mockRejectedValueOnce(
      new ApiClientError("conflict", "修订号过期", "t-1", 409)
    );
    await userEvent.click(screen.getByTestId("save-btn"));
    await waitFor(() => screen.getByTestId("conflict-banner"));
    expect(screen.getByTestId("conflict-banner").textContent).toContain("冲突");
    // 保存调用携带 revision
    expect(mockedFetch).toHaveBeenCalledWith(
      "/factor/7",
      expect.objectContaining({ method: "PATCH" })
    );
    const patchCall = mockedFetch.mock.calls.find(
      ([path, init]) => path === "/factor/7" && (init as RequestInit)?.method === "PATCH"
    )!;
    const init = patchCall[1] as RequestInit;
    expect(JSON.parse(String(init.body)).revision).toBe(1);
  });

  it("策略详情不显示类型切换，版本保存调用 POST versions", async () => {
    renderDetail("strategy");
    await waitFor(() => screen.getByTestId("save-version-btn"));
    expect(screen.queryByLabelText("formula")).toBeNull();
    mockedFetch.mockResolvedValueOnce({ id: 1, version_number: 1, name: "v1" });
    await userEvent.click(screen.getByTestId("save-version-btn"));
    await waitFor(() =>
      expect(mockedFetch).toHaveBeenCalledWith(
        "/strategy/7/versions",
        expect.objectContaining({ method: "POST" })
      )
    );
  });

  it("参数调优入口：弹窗提交 objective 与参数空间 JSON", async () => {
    renderDetail("strategy");
    await waitFor(() => screen.getByTestId("tuning-btn"));
    await userEvent.click(screen.getByTestId("tuning-btn"));
    const dialog = await screen.findByTestId("tuning-dialog");
    expect(dialog).toBeTruthy();
    mockedFetch.mockResolvedValueOnce({ id: "t-9" });
    await userEvent.click(screen.getByTestId("tuning-submit-btn"));
    await waitFor(() =>
      expect(mockedFetch).toHaveBeenCalledWith(
        "/strategy/7/parameter-tunings",
        expect.objectContaining({ method: "POST" })
      )
    );
    const call = mockedFetch.mock.calls.find(([p]) => p === "/strategy/7/parameter-tunings")!;
    const body = JSON.parse(String((call[1] as RequestInit).body));
    expect(body.objective).toBe("annual_return");
    expect(body.param_space).toEqual({ fast_days: [3, 5, 8] });
    expect(body.baseline).toBe(true);
  });

  it("AI 优化按钮发起关联策略的对话", async () => {
    renderDetail("strategy");
    await waitFor(() => screen.getByTestId("ai-optimize-btn"));
    mockedFetch.mockResolvedValueOnce({ conversation_id: 42 });
    await userEvent.click(screen.getByTestId("ai-optimize-btn"));
    await waitFor(() =>
      expect(mockedFetch).toHaveBeenCalledWith(
        "/chat/runs",
        expect.objectContaining({ method: "POST" })
      )
    );
    const call = mockedFetch.mock.calls.find(([p]) => p === "/chat/runs")!;
    const body = JSON.parse(String((call[1] as RequestInit).body));
    expect(body.input).toBe("AI 优化");
    expect(body.active_strategy_id).toBe(7);
  });
});
