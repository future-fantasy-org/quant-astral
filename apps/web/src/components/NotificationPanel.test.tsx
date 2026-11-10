/** 通知面板：未读数渲染、一键已读调用、列表滚动加载。 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationPanel } from "./NotificationPanel";

type FetchCall = { path: string };

const calls: FetchCall[] = [];
let responses: Record<string, unknown> = {};

function mockResponse(path: string) {
  const data = responses[path];
  return {
    ok: true,
    status: 200,
    json: async () => ({ code: 0, message: "ok", data }),
  };
}

beforeEach(() => {
  calls.length = 0;
  responses = {
    "/pandaApi/systemMessage/summary": { unreadCount: 3 },
    "/pandaApi/systemMessage/getMessages?pageNo=1&pageSize=10": {
      messages: [
        { id: 1, title: "回测任务完成", content: "运行 ok", type: "task", status: "unread", createdAt: "2026-11-10T00:00:00" },
        { id: 2, title: "调优任务已取消", content: "已回退", type: "task", status: "unread", createdAt: "2026-11-10T01:00:00" },
      ],
      hasMore: true,
      total: 12,
    },
    "/pandaApi/systemMessage/getMessages?pageNo=2&pageSize=10": {
      messages: [
        { id: 3, title: "更早通知", content: "", type: "task", status: "read", createdAt: "2026-11-09T00:00:00" },
      ],
      hasMore: false,
      total: 12,
    },
    "/pandaApi/systemMessage/read-all": { readCount: 2 },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push({ path });
      return mockResponse(path);
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NotificationPanel", () => {
  it("渲染侧栏未读数（GET /summary）", async () => {
    render(<NotificationPanel />);
    await waitFor(() => {
      expect(screen.getByTestId("notification-unread")).toHaveTextContent("3");
    });
    expect(calls.some((c) => c.path.endsWith("/pandaApi/systemMessage/summary"))).toBe(true);
  });

  it("点开浮层加载消息列表，一键已读调用 read-all 且未读数归零", async () => {
    render(<NotificationPanel />);
    await screen.findByTestId("notification-unread");
    await userEvent.click(screen.getByTestId("notification-bell"));
    expect(await screen.findByText("回测任务完成")).toBeInTheDocument();
    expect(screen.getByText("调优任务已取消")).toBeInTheDocument();

    // 滚动加载：加载更多拉下一页
    await userEvent.click(screen.getByTestId("notification-more"));
    expect(await screen.findByText("更早通知")).toBeInTheDocument();
    expect(
      calls.some((c) => c.path.includes("pageNo=2"))
    ).toBe(true);

    // 一键已读
    responses = { ...responses, "/pandaApi/systemMessage/summary": { unreadCount: 0 } };
    await userEvent.click(screen.getByTestId("notification-read-all"));
    await waitFor(() => {
      expect(calls.some((c) => c.path.endsWith("/pandaApi/systemMessage/read-all"))).toBe(true);
      expect(screen.queryByTestId("notification-unread")).not.toBeInTheDocument();
    });
  });

  it("无未读时不渲染徽标", async () => {
    responses = { ...responses, "/pandaApi/systemMessage/summary": { unreadCount: 0 } };
    render(<NotificationPanel />);
    await waitFor(() => {
      expect(calls.some((c) => c.path.endsWith("/pandaApi/systemMessage/summary"))).toBe(true);
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("notification-unread")).not.toBeInTheDocument();
  });
});
