/*
 * 基于 fetch 的流式 SSE 客户端（EventSource 无法带 Authorization header）。
 * - 自动携带 Bearer；断线自动重连并带 Last-Event-ID 续传
 * - handlers 通过 ref 提供：调用方每次渲染更新 ref.current，
 *   内部始终读最新闭包 —— 防止旧闭包把消息流写进过期状态（旧版踩过的坑）
 */
import { getToken } from './api'

export interface SSEHandlers<E = unknown> {
  onEvent: (event: string, data: E, id: string | null) => void
  onError?: (err: Error) => void
  onOpen?: () => void
}

/** handlers 必须包在 ref 里传入（React 下用 useRef 并在渲染期同步 current） */
export type SSEHandlersRef<E = unknown> = { current: SSEHandlers<E> }

export interface SSEClient {
  close: () => void
  /** 手动触发一次重连（保留 Last-Event-ID） */
  reconnect: () => void
}

export function connectSSE<E = unknown>(
  path: string,
  handlersRef: SSEHandlersRef<E>,
  opts: { maxRetries?: number } = {},
): SSEClient {
  let closed = false
  let lastEventId: string | null = null
  let retries = 0
  let controller: AbortController | null = null
  const maxRetries = opts.maxRetries ?? 30

  async function loop() {
    while (!closed) {
      controller = new AbortController()
      try {
        const headers: Record<string, string> = { Accept: 'text/event-stream' }
        const token = getToken()
        if (token) headers.Authorization = `Bearer ${token}`
        if (lastEventId) headers['Last-Event-ID'] = lastEventId
        const res = await fetch(path, { headers, signal: controller.signal })
        if (!res.ok || !res.body) {
          if (res.status === 401) {
            handlersRef.current.onError?.(new Error('unauthorized'))
            closed = true
            return
          }
          throw new Error(`SSE HTTP ${res.status}`)
        }
        retries = 0
        handlersRef.current.onOpen?.()
        await readStream(res.body)
        // 流正常结束：run_finished 后由调用方 close()；否则小延时后重连兜底
      } catch (err) {
        if (closed || (err as Error).name === 'AbortError') return
        handlersRef.current.onError?.(err as Error)
      }
      if (closed) return
      retries += 1
      if (retries > maxRetries) {
        handlersRef.current.onError?.(new Error('SSE 重连次数超限'))
        return
      }
      await new Promise((r) => setTimeout(r, Math.min(1000 * retries, 8000)))
    }
  }

  async function readStream(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        let event = 'message'
        let data = ''
        let id: string | null = null
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trim()
          else if (line.startsWith('id:')) id = line.slice(3).trim()
        }
        if (id) lastEventId = id
        if (data || event !== 'message') {
          let parsed: E | string = data as E
          try {
            parsed = data ? (JSON.parse(data) as E) : ({} as E)
          } catch {
            /* 保留原始文本 */
          }
          handlersRef.current.onEvent(event, parsed, id)
        }
      }
    }
  }

  void loop()

  return {
    close() {
      closed = true
      controller?.abort()
    },
    reconnect() {
      controller?.abort()
    },
  }
}
