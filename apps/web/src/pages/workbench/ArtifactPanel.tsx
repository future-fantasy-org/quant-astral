import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ExternalLink, Loader2, Play } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { api } from '@/lib/api'
import { CodeEditor } from '@/components/CodeEditor'
import { MarketBadge } from '@/components/MarketBadge'
import { ErrorPane, LoadingPane } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import type { FactorDetail, StrategyDetail, ValidateResult } from '@/types/api'

/** 会话产物面板：只读代码 + 参数 + 校验状态 + 运行入口（可跳详情页编辑） */
export function ArtifactPanel({
  strategyId,
  factorId,
  className,
}: {
  strategyId?: string | null
  factorId?: string | null
  className?: string
}) {
  const navigate = useNavigate()
  const [asset, setAsset] = useState<StrategyDetail | FactorDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [validation, setValidation] = useState<ValidateResult | null>(null)
  const [validating, setValidating] = useState(false)
  const [starting, setStarting] = useState(false)

  const kind: 'strategy' | 'factor' = strategyId ? 'strategy' : 'factor'
  const id = strategyId ?? factorId ?? null

  const load = useCallback(async () => {
    if (!id) return
    setLoading(true)
    setError(null)
    try {
      const data = kind === 'strategy'
        ? await api.get<StrategyDetail>(`/strategy/${id}`)
        : await api.get<FactorDetail>(`/factor/${id}`)
      setAsset(data)
    } catch (e) {
      setError(e)
    } finally {
      setLoading(false)
    }
  }, [id, kind])

  useEffect(() => {
    setAsset(null)
    setValidation(null)
    void load()
  }, [load])

  const validate = async () => {
    if (!asset) return
    setValidating(true)
    try {
      const res =
        kind === 'strategy'
          ? await api.post<ValidateResult>('/strategy/validate-code', {
              code: asset.code,
              market: asset.market,
              reference_market: (asset as StrategyDetail).reference_market,
              scope: 'full',
            })
          : await api.post<ValidateResult>('/factor/validate-code', {
              code: asset.code,
              code_type: (asset as FactorDetail).code_type,
              market: asset.market,
              scope: 'full',
            })
      setValidation(res)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setValidating(false)
    }
  }

  const run = async () => {
    if (!asset) return
    setStarting(true)
    try {
      if (kind === 'strategy') {
        await api.post(`/strategy/run-backtest/${asset.id}`, undefined, { idempotencyKey: crypto.randomUUID() })
        toast.success('回测任务已提交，可在策略详情页查看进度')
        navigate(`/strategies/${asset.id}`)
      } else {
        await api.post(`/factor/run-analysis/${asset.id}`, undefined, { idempotencyKey: crypto.randomUUID() })
        toast.success('因子分析任务已提交，可在因子详情页查看进度')
        navigate(`/factors/${asset.id}`)
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setStarting(false)
    }
  }

  if (!id) return null

  return (
    <div className={cn('flex h-full min-h-0 flex-col overflow-y-auto p-4', className)}>
      {error ? (
        <ErrorPane error={error} onRetry={load} />
      ) : loading || !asset ? (
        <LoadingPane label="加载产物…" />
      ) : (
        <>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[15px] font-semibold text-ink">{asset.name}</h2>
                <MarketBadge market={asset.market} referenceMarket={(asset as StrategyDetail).reference_market} />
                {kind === 'factor' && <Badge variant="outline">{(asset as FactorDetail).code_type === 'formula' ? '公式' : 'Python'}</Badge>}
              </div>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted">{asset.description || '暂无描述'}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(kind === 'strategy' ? `/strategies/${asset.id}` : `/factors/${asset.id}`)}
            >
              <ExternalLink /> 详情
            </Button>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void validate()} disabled={validating}>
              {validating ? <Loader2 className="animate-spin" /> : null}
              校验代码
            </Button>
            <Button variant="default" size="sm" onClick={() => void run()} disabled={starting || validation?.ok === false}>
              {starting ? <Loader2 className="animate-spin" /> : <Play />}
              {kind === 'strategy' ? '运行回测' : '运行分析'}
            </Button>
            {validation && (
              <Badge variant={validation.ok ? 'good' : 'bad'}>
                {validation.ok ? '校验通过' : `${validation.errors.length} 个错误`}
              </Badge>
            )}
          </div>

          <div className="mt-3">
            <p className="pb-1.5 text-xs font-medium text-muted">参数（只读，详情页可编辑）</p>
            <pre className="max-h-40 overflow-auto rounded-lg bg-surface-3/70 p-2.5 font-mono text-xs leading-relaxed text-ink">
              {JSON.stringify(
                kind === 'strategy'
                  ? { backtest: (asset as StrategyDetail).parameters.backtest, strategy: (asset as StrategyDetail).parameters.strategy }
                  : (asset as FactorDetail).parameters.analysis,
                null,
                2,
              )}
            </pre>
          </div>

          <div className="mt-3 min-h-0 flex-1">
            <p className="pb-1.5 text-xs font-medium text-muted">代码（只读）</p>
            <CodeEditor value={asset.code || '# 暂无代码'} readOnly minHeight={200} errors={validation?.ok === false ? validation.errors : undefined} />
          </div>
          <p className="mt-2 text-[11px] text-muted/70">修订号 r{asset.revision} · 更新于 {asset.updated_at?.slice(0, 10) ?? '—'}</p>
        </>
      )}
    </div>
  )
}
