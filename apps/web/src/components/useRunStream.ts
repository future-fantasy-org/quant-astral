import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { connectSSE, type SSEController } from '@/lib/sse'
import type { RunProgress } from '@/types/api'

/**
 * 运行进度流：订阅 /strategy-runs/{id}/stream 或 /factor-runs/{id}/stream，
 * 终态后自动停止并回调。
 */
export function useRunStream(
  runId: string | null,
  streamPath: (id: string) => string,
  onTerminal?: () => void,
) {
  const [progress, setProgress] = useState<RunProgress | null>(null)
  const sseRef = useRef<SSEController | null>(null)
  const onTerminalRef = useRef(onTerminal)
  onTerminalRef.current = onTerminal

  useEffect(() => {
    setProgress(null)
    if (!runId) return
    let stop = false
    const checkAndStream = async () => {
      // 先拉一次摘要确认是否还在跑
      const summary = await api.get<{ status: string }>(streamPath(runId).replace(/\/stream$/, '')).catch(() => null)
      if (summary && ['succeeded', 'failed', 'cancelled'].includes(summary.status)) {
        onTerminalRef.current?.()
        return
      }
      if (stop) return
      sseRef.current = connectSSE(streamPath(runId), {
        onEvent: (event, data) => {
          if (event === 'progress' || data?.stage != null) {
            setProgress({ stage: data.stage, percent: data.percent, message: data.message })
          }
          if (event === 'done' || event === 'finished' || ['succeeded', 'failed', 'cancelled'].includes(data?.status)) {
            sseRef.current?.close()
            onTerminalRef.current?.()
          }
        },
      })
    }
    void checkAndStream()
    return () => {
      stop = true
      sseRef.current?.close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId])

  return progress
}
