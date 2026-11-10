/** 鉴权状态：qa_token 存取与登录态辅助（dev token 兼容既有测试）。 */
import { useEffect, useState } from "react";
import { apiFetch } from "../api/client";

export const TOKEN_KEY = "qa_token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export function isLoggedIn(): boolean {
  return getToken() !== null;
}

export interface CurrentUser {
  id: number;
  username: string;
  email: string;
}

/** 拉取当前用户（/auth/me）；失败返回 null（含 401）。 */
export async function fetchCurrentUser(): Promise<CurrentUser | null> {
  try {
    const data = await apiFetch<{ user: CurrentUser }>("/auth/me");
    return data.user;
  } catch {
    return null;
  }
}

/** 侧栏用户区：加载当前用户名；dev token 下接口不可用仍显示占位。 */
export function useCurrentUser(): CurrentUser | null {
  const [user, setUser] = useState<CurrentUser | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchCurrentUser().then((u) => {
      if (alive) setUser(u);
    });
    return () => {
      alive = false;
    };
  }, []);
  return user;
}

export async function login(
  account: string,
  password: string
): Promise<{ user: CurrentUser }> {
  const data = await apiFetch<{ access_token: string; user: CurrentUser }>(
    "/auth/login",
    { method: "POST", body: JSON.stringify({ account, password }) }
  );
  setToken(data.access_token);
  return { user: data.user };
}

export async function registerUser(
  username: string,
  email: string,
  password: string
): Promise<{ user: CurrentUser }> {
  const data = await apiFetch<{ user: CurrentUser }>("/auth/register", {
    method: "POST",
    body: JSON.stringify({ username, email, password }),
  });
  return { user: data.user };
}

export async function logout(): Promise<void> {
  try {
    await apiFetch("/auth/logout", { method: "POST" });
  } catch {
    /* 接口失败也照样清除本地登录态 */
  }
  clearToken();
}
