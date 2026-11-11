// 认证状态：token 存 localStorage（key: qa_token），user 信息随登录返回
import { createStore } from './createStore';

export interface AuthUser {
  id: string;
  username: string;
}

interface AuthState {
  token: string | null;
  user: AuthUser | null;
}

const TOKEN_KEY = 'qa_token';
const USER_KEY = 'qa_user';

function loadInitial(): AuthState {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const userRaw = localStorage.getItem(USER_KEY);
    return {
      token,
      user: userRaw ? (JSON.parse(userRaw) as AuthUser) : null,
    };
  } catch {
    return { token: null, user: null };
  }
}

export const authStore = createStore<AuthState>(loadInitial());

export const authActions = {
  login(token: string, user: AuthUser): void {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    authStore.setState({ token, user });
  },
  logout(): void {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    authStore.setState({ token: null, user: null });
  },
};
