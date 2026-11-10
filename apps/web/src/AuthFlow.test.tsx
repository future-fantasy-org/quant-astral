/** 登录注册流程测试：路由守卫、登录存 token、注册校验、退出登录。 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

function fetchRoute(url: string, init?: RequestInit): { url: string; init?: RequestInit } {
  return { url, init };
}

const API = "/pandaApi/agent_quant/api";

function mockAuthApi() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${API}/auth/login` && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      const known = body.account === "trader01" || body.account.endsWith("@example.com");
      if (known && body.password === "password123") {
        return new Response(
          JSON.stringify({
            code: 0,
            message: "ok",
            data: {
              access_token: "tok-123",
              token_type: "bearer",
              user: { id: 2, username: "trader01", email: "t@example.com" },
            },
            trace_id: "t",
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ code: "unauthenticated", message: "账号或密码错误", data: null, trace_id: "t" }),
        { status: 401 }
      );
    }
    if (url === `${API}/auth/me`) {
      const auth = (init?.headers as Record<string, string>)?.Authorization ?? "";
      if (auth.endsWith("tok-123")) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: "ok",
            data: { user: { id: 2, username: "trader01", email: "t@example.com" } },
            trace_id: "t",
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ code: "unauthenticated", message: "无效令牌", data: null, trace_id: "t" }),
        { status: 401 }
      );
    }
    if (url === `${API}/auth/register` && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({
          code: 0,
          message: "ok",
          data: { user: { id: 3, username: body.username, email: body.email } },
          trace_id: "t",
        }),
        { status: 200 }
      );
    }
    if (url === `${API}/auth/logout`) {
      return new Response(JSON.stringify({ code: 0, message: "ok", data: { ok: true }, trace_id: "t" }), {
        status: 200,
      });
    }
    // 其余业务接口：空分页/空对象兜底
    return new Response(
      JSON.stringify({ code: 0, message: "ok", data: { items: [], total: 0, has_more: false, next_offset: null }, trace_id: "t" }),
      { status: 200 }
    );
  });
}

beforeEach(() => {
  localStorage.removeItem("qa_token");
  window.history.replaceState({}, "", "/");
});

describe("登录注册流程", () => {
  it("未登录访问受保护路由跳 /login 并携带回跳参数", async () => {
    vi.stubGlobal("fetch", mockAuthApi());
    window.history.replaceState({}, "", "/settings");
    render(<App />);
    expect(await screen.findByTestId("login-page")).toBeTruthy();
    expect(window.location.pathname).toBe("/login");
    expect(window.location.search).toContain("redirect=%2Fsettings");
    vi.unstubAllGlobals();
  });

  it("登录成功存 token 并跳工作台", async () => {
    const fetchMock = mockAuthApi();
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    await userEvent.type(await screen.findByTestId("login-account"), "trader01");
    await userEvent.type(screen.getByTestId("login-password"), "password123");
    await userEvent.click(screen.getByTestId("login-submit"));
    expect(await screen.findByTestId("workspace")).toBeTruthy();
    expect(localStorage.getItem("qa_token")).toBe("tok-123");
    const loginCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/auth/login"));
    expect(fetchRoute(String(loginCall![0]), loginCall![1]).init?.method).toBe("POST");
    vi.unstubAllGlobals();
  });

  it("登录失败展示错误且不存 token", async () => {
    vi.stubGlobal("fetch", mockAuthApi());
    render(<App />);
    await userEvent.type(await screen.findByTestId("login-account"), "trader01");
    await userEvent.type(screen.getByTestId("login-password"), "wrong-pass");
    await userEvent.click(screen.getByTestId("login-submit"));
    expect(await screen.findByTestId("login-error")).toBeTruthy();
    expect(localStorage.getItem("qa_token")).toBe(null);
    vi.unstubAllGlobals();
  });

  it("注册表单校验：空表单与密码不一致不提交", async () => {
    vi.stubGlobal("fetch", mockAuthApi());
    window.history.replaceState({}, "", "/register");
    render(<App />);
    await userEvent.type(await screen.findByTestId("register-password"), "password123");
    await userEvent.type(screen.getByTestId("register-confirm"), "different");
    await userEvent.click(screen.getByTestId("register-submit"));
    expect(screen.getAllByText(/用户名长度需为 4-32/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/两次输入的密码不一致/).length).toBeGreaterThan(0);
    expect(localStorage.getItem("qa_token")).toBe(null);
    vi.unstubAllGlobals();
  });

  it("注册成功后自动登录并跳工作台", async () => {
    vi.stubGlobal("fetch", mockAuthApi());
    window.history.replaceState({}, "", "/register");
    render(<App />);
    await userEvent.type(await screen.findByTestId("register-username"), "newtrader");
    await userEvent.type(screen.getByTestId("register-email"), "n@example.com");
    await userEvent.type(screen.getByTestId("register-password"), "password123");
    await userEvent.type(screen.getByTestId("register-confirm"), "password123");
    await userEvent.click(screen.getByTestId("register-submit"));
    expect(await screen.findByTestId("workspace")).toBeTruthy();
    expect(localStorage.getItem("qa_token")).toBe("tok-123");
    vi.unstubAllGlobals();
  });

  it("退出登录清除 token 并回 /login", async () => {
    vi.stubGlobal("fetch", mockAuthApi());
    localStorage.setItem("qa_token", "tok-123");
    render(<App />);
    await userEvent.click(await screen.findByTestId("logout-button"));
    expect(await screen.findByTestId("login-page")).toBeTruthy();
    expect(localStorage.getItem("qa_token")).toBe(null);
    vi.unstubAllGlobals();
  });
});
