// fetchClient：统一信封解包、业务 code≠0 抛错、401 跳登录
// 契约见 docs/version2-api-contract.md §0
import type { Envelope, Page } from '../types/api';
import { ERROR_CODE_MESSAGE } from '../types/api';
import { authActions, authStore } from '../stores/auth';

export class ApiError extends Error {
  code: number;
  requestId?: string;
  /** 结构化错误详情（如校验错误列表） */
  detail?: unknown;

  constructor(code: number, message: string, requestId?: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.requestId = requestId;
    this.detail = detail;
  }
}

/** 统一入口前缀（契约 §0） */
export const API_BASE = '/pandaApi/agent_quant/api';
const BASE = API_BASE;

function authHeaders(): Record<string, string> {
  const token = authStore.getState().token;  return token ? { Authorization: `Bearer ${token}` } : {};
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  /** 额外请求头（如 Idempotency-Key） */
  headers?: Record<string, string>;
  /** 401 时是否跳转登录页（默认 true；登录接口自身设 false） */
  redirectOn401?: boolean;
}

/** 发起请求并解包信封；code≠0 抛 ApiError */
export async function apiFetch<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const url = path.startsWith('http') || path.startsWith('/pandaApi') ? path : `${BASE}${path}`;
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(-1, '网络连接失败，请检查网络后重试');
  }

  // 204 / 空信封
  if (resp.status === 204) return undefined as T;

  let env: Envelope<T> | null = null;
  try {
    env = (await resp.json()) as Envelope<T>;
  } catch {
    throw new ApiError(-1, `服务响应格式异常（HTTP ${resp.status}）`);
  }

  if (env && typeof env.code === 'number') {
    if (env.code === 0) return env.data;
    // 业务层 401：清理 token 并跳登录
    if (env.code === 40101 || resp.status === 401) {
      authActions.logout();
      if (opts.redirectOn401 !== false && window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    throw new ApiError(
      env.code,
      env.message || ERROR_CODE_MESSAGE[env.code] || `请求失败（code ${env.code}）`,
      env.request_id,
      (env as { errors?: unknown }).errors,
    );
  }

  // 非信封响应：HTTP 层错误
  if (!resp.ok) {
    if (resp.status === 401) {
      authActions.logout();
      if (opts.redirectOn401 !== false && window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    throw new ApiError(resp.status, `请求失败（HTTP ${resp.status}）`);
  }
  return env as unknown as T;
}

/** 分页 GET 便捷封装 */
export function apiGetPage<T>(
  path: string,
  query: Record<string, string | number | undefined> = {},
  signal?: AbortSignal,
): Promise<Page<T>> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  const q = qs.toString();
  return apiFetch<Page<T>>(q ? `${path}?${q}` : path, { signal });
}

/** 下载类接口（CSV/PDF/xlsx）：带认证触发浏览器下载 */
export async function apiDownload(path: string, filename: string): Promise<void> {
  const url = path.startsWith('/pandaApi') ? path : `${BASE}${path}`;
  const resp = await fetch(url, { headers: authHeaders() });
  if (!resp.ok) throw new ApiError(resp.status, `下载失败（HTTP ${resp.status}）`);
  const blob = await resp.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
}
