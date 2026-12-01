import type { Envelope } from '@/types/api'

export const API_PREFIX = '/quantApi/agent_quant/api'
export const TRADE_PREFIX = '/quantApi/poc/trade/simulation-accounts'
export const MSG_PREFIX = '/quantApi/systemMessage'
export const WALLET_PREFIX = '/quantApi/userWallet'

const TOKEN_KEY = 'qa_v4_token'
const USER_KEY = 'qa_v4_user'

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export function setAuthStorage(token: string | null, user: { id: string; username: string } | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user))
    else localStorage.removeItem(USER_KEY)
  } catch {}
}

export function getStoredUser(): { id: string; username: string } | null {
  try {
    const raw = localStorage.getItem(USER_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export class ApiClientError extends Error {
  code: number
  httpStatus: number
  data?: any
  constructor(code: number, message: string, httpStatus = 200, data?: any) {
    super(message)
    this.code = code
    this.httpStatus = httpStatus
    this.data = data
  }
}

interface RequestOpts {
  method?: string
  body?: any
  headers?: Record<string, string>
  rawPath?: boolean
  idempotencyKey?: string
}

export async function apiRequest<T = any>(path: string, opts: RequestOpts = {}): Promise<T> {
  const url = opts.rawPath ? path : `${API_PREFIX}${path}`
  const headers: Record<string, string> = { ...(opts.headers || {}) }
  const token = getToken()
  if (token) headers['Authorization'] = `Bearer ${token}`
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey
  if (opts.body !== undefined && !(opts.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
  }

  const resp = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? (opts.body instanceof FormData ? opts.body : JSON.stringify(opts.body)) : undefined,
  })

  if (resp.status === 204) return undefined as T

  let json: Envelope<T> | null = null
  try {
    json = await resp.json()
  } catch {
    throw new ApiClientError(50001, `服务器返回非 JSON 响应 (HTTP ${resp.status})`, resp.status)
  }

  if (resp.status === 401 || json?.code === 40101) {
    setAuthStorage(null, null)
    if (!window.location.pathname.startsWith('/login')) {
      window.location.href = '/login'
    }
    throw new ApiClientError(40101, json?.message || '请先登录', 401)
  }

  if (!json || json.code !== 0) {
    throw new ApiClientError(json?.code || 50001, json?.message || `请求失败 (HTTP ${resp.status})`, resp.status, json?.data)
  }

  return json.data
}

export async function apiDownload(path: string, filename: string, rawPath = false) {
  const url = rawPath ? path : `${API_PREFIX}${path}`
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token) headers['Authorization'] = `Bearer ${token}`
  const resp = await fetch(url, { headers })
  if (!resp.ok) throw new Error(`下载失败 (HTTP ${resp.status})`)
  const blob = await resp.blob()
  const objUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(objUrl), 1000)
}

/** Stream SSE over fetch (supports Authorization header!) */
export function subscribeSSE(
  path: string,
  onEvent: (eventType: string, data: any) => void,
  onError?: (err: any) => void,
  rawPath = false
): () => void {
  const ctrl = new AbortController()
  const url = rawPath ? path : `${API_PREFIX}${path}`
  const headers: Record<string, string> = { Accept: 'text/event-stream' }
  const token = getToken()
  if (token) headers['Authorization'] = `Bearer ${token}`

  ;(async () => {
    try {
      const resp = await fetch(url, { headers, signal: ctrl.signal })
      if (!resp.ok || !resp.body) {
        onError?.(new Error(`SSE HTTP ${resp.status}`))
        return
      }
      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let curEvent = 'message'
      let curData: string[] = []

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() || ''

        for (const line of lines) {
          if (line.startsWith('event:')) {
            curEvent = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            curData.push(line.slice(5).trim())
          } else if (line === '') {
            if (curData.length) {
              const raw = curData.join('\n')
              try {
                onEvent(curEvent, JSON.parse(raw))
              } catch {
                onEvent(curEvent, raw)
              }
            }
            curEvent = 'message'
            curData = []
          }
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') onError?.(err)
    }
  })()

  return () => ctrl.abort()
}
