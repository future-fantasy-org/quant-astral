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

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const res = await fetch(`${API_PREFIX}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...getAuthHeaders(),
      ...(init.headers ?? {}),
    },
  });
  const body = (await res.json()) as Envelope<T>;
  if (res.ok && body.code === 0) return body.data;
  throw new ApiClientError(
    String(body.code),
    body.message,
    body.trace_id,
    res.status
  );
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
