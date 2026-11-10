/** API 客户端：统一前缀、错误信封解包、追踪标识透传。 */

const API_PREFIX = "/pandaApi/agent_quant/api";

export class ApiClientError extends Error {
  code: string;
  traceId: string;
  status: number;

  constructor(code: string, message: string, traceId: string, status: number) {
    super(message);
    this.code = code;
    this.traceId = traceId;
    this.status = status;
  }
}

interface Envelope<T> {
  code: number | string;
  message: string;
  data: T;
  trace_id: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  has_more: boolean;
  next_offset: number | null;
}

export function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem("qa_token") ?? "dev";
  return { Authorization: `Bearer ${token}` };
}

/** 401 处理：非登录页上的登录态请求失效 → 清 token 跳登录（登录/注册接口与 dev token 豁免）。 */
function handleUnauthorized(path: string): boolean {
  const token = localStorage.getItem("qa_token");
  if (!token || token === "dev") return false;
  if (path.includes("/auth/login") || path.includes("/auth/register")) return false;
  if (window.location.pathname.startsWith("/login")) return false;
  localStorage.removeItem("qa_token");
  const redirect = encodeURIComponent(
    window.location.pathname + window.location.search
  );
  window.location.assign(`/login?redirect=${redirect}`);
  return true;
}

/** 内部共享实现：发起请求并解包业务信封；unwrap=false 时返回原始 Response（下载用）。 */
async function request<T>(
  path: string,
  init: RequestInit,
  unwrap: boolean
): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...getAuthHeaders(),
      ...(init.headers ?? {}),
    },
  });
  if (!unwrap) {
    if (res.status === 401) handleUnauthorized(path);
    return res as unknown as T;
  }
  const body = (await res.json()) as Envelope<T>;
  if (res.status === 401 && handleUnauthorized(path)) {
    throw new ApiClientError(
      String(body.code),
      body.message,
      body.trace_id,
      res.status
    );
  }
  if (res.ok && (body.code === 0 || body.code === "0")) return body.data;
  throw new ApiClientError(
    String(body.code),
    body.message,
    body.trace_id,
    res.status
  );
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  return request<T>(`${API_PREFIX}${path}`, init, true);
}

export async function apiPage<T>(
  path: string,
  params: { offset?: number; limit?: number } & Record<string, unknown> = {}
): Promise<Page<T>> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) qs.set(k, String(v));
  }
  const q = qs.toString();
  return apiFetch<Page<T>>(`${path}${q ? `?${q}` : ""}`);
}

/** 全路径请求（不走业务前缀）：交易数据接口 /pandaApi/poc/trade 等。 */
export async function apiFetchFull<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  return request<T>(path, init, true);
}

/** 全路径下载（日志时间范围导出、日报 Excel）。 */
export async function apiDownloadFull(path: string, filename: string): Promise<void> {
  await download(path, filename);
}

export const API_PREFIX_EXPORT = API_PREFIX; // 语义别名：导出链接用

/** 导出链接（带鉴权下载由调用方拦截处理）；测试断言运行 id 在链接中。 */
export function exportUrl(path: string): string {
  return `${API_PREFIX}${path}`;
}

/** 鉴权下载共享实现：拉取二进制并触发浏览器保存。 */
async function download(path: string, filename: string): Promise<void> {
  const res = await fetch(path, { headers: getAuthHeaders() });
  if (res.status === 401 && handleUnauthorized(path))
    throw new ApiClientError("unauthenticated", "登录已失效", "", 401);
  if (!res.ok) throw new ApiClientError("download_failed", `下载失败 (${res.status})`, "", res.status);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** 鉴权下载二进制/文本资源（CSV/PDF），触发浏览器下载。 */
export async function apiDownload(path: string, filename: string): Promise<void> {
  await download(`${API_PREFIX}${path}`, filename);
}
