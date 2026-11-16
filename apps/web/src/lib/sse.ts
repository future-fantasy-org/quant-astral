import { getToken } from './api'

export interface SSEHandlers {
  onEvent: (event: string, data: any, id: string | null) => void
  onError?: (err: Error) => void
  onOpen?: () => void
}

export interface SSEController {
  close: () => void
  /** 手动触发一次重连（保留 Last-Event-ID） */
  reconnect: () => void
}

/**
 * 基于 fetch 的 SSE 客户端：
 * - 自动携带 Authorization Bearer（EventSource 无法带 header）
 * - 断开后自动重连，带 Last-Event-ID 续传
 * - 服务端显式结束（done 事件或流正常关闭）后停止
 */
export function connectSSE(path: string, handlers: SSEHandlers, opts: { maxRetries?: number } = {}): SSEController {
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
            handlers.onError?.(new Error('unauthorized'))
            closed = true
            return
          }
          throw new Error(`SSE HTTP ${res.status}`)
        }
        retries = 0
        handlers.onOpen?.()
        await readStream(res.body)
        // 流正常结束：若事件里有 done/run_finished，由调用方 close；这里小延时后重连兜底
      } catch (err) {
        if (closed || (err as Error).name === 'AbortError') return
        handlers.onError?.(err as Error)
      }
      if (closed) return
      retries += 1
      if (retries > maxRetries) {
        handlers.onError?.(new Error('SSE 重连次数超限'))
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
          let parsed: any = data
          try {
            parsed = data ? JSON.parse(data) : {}
          } catch { /* 保留原始文本 */ }
          handlers.onEvent(event, parsed, id)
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
