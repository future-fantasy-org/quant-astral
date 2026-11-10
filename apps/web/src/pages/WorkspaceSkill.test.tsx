import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessageParts, WorkspacePage } from "./WorkspacePage";
import { apiDownload, apiFetch, apiPage } from "../api/client";

vi.mock("../api/client", () => ({
  apiFetch: vi.fn(),
  apiPage: vi.fn(),
  apiDownload: vi.fn(),
  getAuthHeaders: () => ({ Authorization: "Bearer dev" }),
  API_PREFIX_EXPORT: "/pandaApi/agent_quant/api",
  ApiClientError: class ApiClientError extends Error {},
}));

const mockedFetch = vi.mocked(apiFetch);
const mockedPage = vi.mocked(apiPage);
const mockedDownload = vi.mocked(apiDownload);

beforeEach(() => {
  vi.clearAllMocks();
});

function renderWorkspace() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <WorkspacePage />
    </MemoryRouter>
  );
}

describe("WorkspacePage `/` 技能浮层", () => {
  it("输入 / 检索技能，选中生成 chip，可删除", async () => {
    const user = userEvent.setup();
    mockedPage.mockImplementation((path: string) => {
      if (path.startsWith("/chat/conversations")) {
        return Promise.resolve({ items: [], total: 0, has_more: false, next_offset: null });
      }
      if (path.startsWith("/quant-skills")) {
        return Promise.resolve({
          items: [
            { id: "market-risk-radar", name: "市场风险雷达", description: "风险指标表" },
            { id: "ma-cross", name: "均线交叉", description: "金叉死叉信号" },
          ],
          total: 2,
          has_more: false,
          next_offset: null,
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    mockedFetch.mockResolvedValue({
      conversation_id: 1, input_message_id: 1, output_message_id: 2,
      run_id: "r1", status: "running", events_url: "/chat/runs/r1/events",
    });

    renderWorkspace();
    const input = screen.getByTestId("chat-input");
    await user.type(input, "/");
    const overlay = await screen.findByTestId("skill-overlay");
    expect(overlay).toBeInTheDocument();
    await user.click(screen.getByTestId("skill-option-ma-cross"));

    // chip 出现，浮层关闭，输入中的 /query 被清掉
    expect(screen.getByTestId("skill-chip-ma-cross")).toBeInTheDocument();
    expect(screen.queryByTestId("skill-overlay")).toBeNull();
    expect(input).toHaveValue("");

    // 可删除
    await user.click(screen.getByRole("button", { name: "remove-skill-ma-cross" }));
    expect(screen.queryByTestId("skill-chip-ma-cross")).toBeNull();
  });

  it("skill_run 卡片逐项展示命令/退出码/校验，文件区分生成与源并下载", async () => {
    const user = userEvent.setup();
    render(
      <MessageParts
        parts={[
          {
            id: "p1",
            kind: "card",
            category: "skill_run",
            status: "done",
            text: "",
            data: {
              run_id: "run-1",
              skill_id: "market-risk-radar",
              command: "python main.py",
              status: "completed",
              exit_code: 0,
              validation_status: "passed",
              stdout: "risk radar done",
              stderr: "",
              artifacts: [
                { path: "report.md", size_bytes: 300, media_type: "text/markdown", kind: "generated", download_url: "/quant-skill-runs/market-risk-radar/run-1/files/report.md" },
                { path: "main.py", size_bytes: 100, media_type: "text/x-python", kind: "source", download_url: "/quant-skill-runs/market-risk-radar/run-1/files/main.py" },
              ],
            },
          },
        ]}
        runId="agent-1"
        onResolve={vi.fn()}
      />
    );
    expect(screen.getByTestId("skill-run-command")).toHaveTextContent("python main.py");
    expect(screen.getByTestId("skill-run-exit-code")).toHaveTextContent("0");
    expect(screen.getByTestId("skill-run-validation")).toHaveTextContent("passed");
    expect(screen.getByTestId("skill-run-stdout")).toHaveTextContent("risk radar done");
    const gen = screen.getByTestId("skill-file-report.md");
    expect(gen).toHaveTextContent("生成");
    expect(screen.getByTestId("skill-file-main.py")).toHaveTextContent("源");

    await user.click(gen.querySelector("a")!);
    await vi.waitFor(() => {
      expect(mockedDownload).toHaveBeenCalledWith(
        "/quant-skill-runs/market-risk-radar/run-1/files/report.md",
        "report.md"
      );
    });
  });
});
