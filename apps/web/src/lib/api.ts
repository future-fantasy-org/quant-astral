/*
 * fetch 客户端：信封解包、JWT、Idempotency-Key、download、401 统一登出。
 * B/C/D 队友统一用 `api.get/post/patch/put/del`，不要自己 fetch。
 */
import type { Envelope } from '@/types/api'
import { useAppStore } from '@/store/app'

export const API_BASE = '/quantApi/agent_quant/api'

export class ApiError extends Error {
  code: number
  status: number
  constructor(message: string, code: number, status: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

/** 从 zustand store 同步读 token（store 不反向依赖 api，无循环） */
export function getToken(): string | null {
  return useAppStore.getState().token
}

function buildQuery(query: Record<string, string | number | boolean | null | undefined> | undefined): string {
  if (!query) return ''
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v != null && v !== '') params.set(k, String(v))
  }
  const s = params.toString()
  return s ? `?${s}` : ''
}

export interface RequestOptions {
  method?: string
  query?: Record<string, string | number | boolean | null | undefined>
  body?: unknown
  idempotencyKey?: string
  signal?: AbortSignal
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const url = path.startsWith('http') || path.startsWith('/quantApi') ? path : `${API_BASE}${path}`
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey

  let res: Response
  try {
    res = await fetch(url + buildQuery(opts.query), {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    })
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    throw new ApiError('网络错误：无法连接到服务，请检查后端是否已启动', -1, 0)
  }

  if (res.status === 401) {
    useAppStore.getState().logout()
    throw new ApiError('登录已过期，请重新登录', 40101, 401)
  }

  if (res.status === 204) return undefined as T

  let envelope: Envelope<T>
  try {
    envelope = (await res.json()) as Envelope<T>
  } catch {
    throw new ApiError(`服务响应异常（HTTP ${res.status}）`, 50001, res.status)
  }

  if (envelope.code !== 0) {
    throw new ApiError(envelope.message || '请求失败', envelope.code, res.status)
  }
  return envelope.data
}

export const api = {
  get: <T>(path: string, query?: RequestOptions['query'], signal?: AbortSignal) =>
    request<T>(path, { query, signal }),
  post: <T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    request<T>(path, { ...opts, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PUT', body }),
  del: <T>(path: string, query?: RequestOptions['query']) => request<T>(path, { method: 'DELETE', query }),
}

/** 认证下载（CSV/PDF/xlsx 等）：带 Bearer，业务错误时解析信封抛 ApiError */
export async function downloadFile(
  path: string,
  filename: string,
  query?: RequestOptions['query'],
): Promise<void> {
  const url = (path.startsWith('/quantApi') ? path : `${API_BASE}${path}`) + buildQuery(query)
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(url, { headers })
  if (!res.ok) {
    let message = `下载失败（HTTP ${res.status}）`
    try {
      const env = (await res.json()) as Envelope<unknown>
      if (env.code !== 0) message = env.message
    } catch {
      /* 非 JSON 响应 */
    }
    throw new ApiError(message, -1, res.status)
  }
  const blob = await res.blob()
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

/** 浏览器端导出文本（原型 core.js download 行为） */
export function downloadText(filename: string, contents: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([contents], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
