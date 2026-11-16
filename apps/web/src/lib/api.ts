import type { Envelope } from '@/types/api'

export const API_BASE = '/pandaApi/agent_quant/api'
const TOKEN_KEY = 'qa.token'
const USER_KEY = 'qa.user'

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

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setAuth(token: string, user: { id: string; username: string }) {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}

export function clearAuth() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
}

export function getStoredUser(): { id: string; username: string } | null {
  try {
    const raw = localStorage.getItem(USER_KEY)
    return raw ? (JSON.parse(raw) as { id: string; username: string }) : null
  } catch {
    return null
  }
}

export interface RequestOptions {
  method?: string
  query?: Record<string, string | number | boolean | null | undefined>
  body?: unknown
  idempotencyKey?: string
  signal?: AbortSignal
}

function buildQuery(query: RequestOptions['query']): string {
  if (!query) return ''
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v != null && v !== '') params.set(k, String(v))
  }
  const s = params.toString()
  return s ? `?${s}` : ''
}

let unauthorizedHandler: (() => void) | null = null
export function onUnauthorized(fn: () => void) {
  unauthorizedHandler = fn
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const url = path.startsWith('http') || path.startsWith('/pandaApi') ? path : `${API_BASE}${path}`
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
    clearAuth()
    unauthorizedHandler?.()
    throw new ApiError('登录已过期，请重新登录', 40101, 401)
  }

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

/** 下载文件（CSV/PDF/xlsx/日志等），带认证，业务错误时抛 ApiError */
export async function downloadFile(path: string, filename: string, query?: RequestOptions['query']): Promise<void> {
  const url = (path.startsWith('/pandaApi') ? path : `${API_BASE}${path}`) + buildQuery(query)
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  let res: Response
  try {
    res = await fetch(url, { headers })
  } catch {
    throw new ApiError('网络错误：无法连接到服务', -1, 0)
  }
  if (!res.ok) {
    let msg = `下载失败（HTTP ${res.status}）`
    try {
      const j = (await res.json()) as Envelope<unknown>
      if (j.code !== 0) msg = j.message
    } catch { /* ignore */ }
    throw new ApiError(msg, 50001, res.status)
  }
  const blob = await res.blob()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5_000)
}
