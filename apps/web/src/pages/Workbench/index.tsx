/*
 * 对话工作台（/）：左对话 + 9px 拖拽分隔 + 右栏（报告|产物 分段 + 收起）。
 * 布局对齐 prototype desk.js P.pages.desk：grid minmax(318px,Xfr) 9px minmax(0,100-X fr)，
 * 30%–70% 夹取；无报告/产物时 solo 单栏。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { Icon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { runStatus } from '@/lib/format'
import type {
  CardFactorData,
  CardRunResultData,
  CardStrategyData,
  ChatTemplate,
  Message,
} from '@/types/api'
import { useWorkbench } from './useWorkbench'
import { MessageList } from './MessageList'
import { Composer } from './Composer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Empty } from '@/components/ui/empty'
import RunReport from '@/components/report/RunReport'

interface ArtifactRow {
  partId: string
  kind: 'strategy' | 'factor' | 'run'
  title: string
  subtitle: string
  entry?: string
  runId?: string
  status?: string
}

function collectArtifacts(messages: Message[]): ArtifactRow[] {
  const rows: ArtifactRow[] = []
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.kind !== 'card') continue
      if (p.type === 'card/strategy') {
        const d = p.data as unknown as CardStrategyData
        rows.push({ partId: p.part_id, kind: 'strategy', title: d.name, subtitle: `策略 · ${d.market}`, entry: d.entry })
      } else if (p.type === 'card/factor') {
        const d = p.data as unknown as CardFactorData
        rows.push({ partId: p.part_id, kind: 'factor', title: d.name, subtitle: `因子 · ${d.market}`, entry: d.entry })
      } else if (p.type === 'card/run_result') {
        const d = p.data as unknown as CardRunResultData
        rows.push({
          partId: p.part_id,
          kind: 'run',
          title: d.run_type === 'factor_analysis' ? '因子分析报告' : '回测报告',
          subtitle: `run ${d.run_id}`,
          runId: d.run_id,
          status: d.status,
        })
      }
    }
  }
  return rows.reverse()
}

export default function Workbench() {
  const navigate = useNavigate()
  const workbench = useWorkbench()
  const [templates, setTemplates] = useState<ChatTemplate[]>([])
  const [tab, setTab] = useState<'report' | 'artifacts'>('report')
  const [width, setWidth] = useState(37) // 左栏百分比，30–70
  const deskRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  useEffect(() => {
    api.get<ChatTemplate[]>('/chat/templates').then(setTemplates).catch(() => setTemplates([]))
  }, [])

  const artifacts = collectArtifacts(workbench.messages)
  const hasRight = workbench.rightOpen && (workbench.report != null || artifacts.length > 0)
  const onDividerPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [])

  const onDividerPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    const box = deskRef.current?.getBoundingClientRect()
    if (!box) return
    const pct = ((e.clientX - box.left) / box.width) * 100
    setWidth(Math.min(70, Math.max(30, Math.round(pct))))
  }, [])

  const onDividerKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      setWidth((w) => Math.min(70, Math.max(30, w + (e.key === 'ArrowLeft' ? -3 : 3))))
    }
  }, [])

  return (
    <div
      ref={deskRef}
      className={cn('desk h-full min-h-0 min-w-0', !hasRight && 'solo')}
      style={
        hasRight
          ? ({ '--chat-w': `${width}fr`, '--report-w': `${100 - width}fr` } as React.CSSProperties)
          : undefined
      }
    >
      {/* 对话面板 */}
      <section
        aria-label="对话"
        className="chat-panel flex min-h-0 min-w-0 flex-col rounded-panel border border-line bg-[var(--chat-panel)] max-[630px]:flex-none max-[630px]:min-h-[calc(100dvh-56px)]"
      >
        <header className="chat-head flex min-h-[57px] min-w-0 items-center justify-between gap-[8px] border-b border-line px-[16px] py-[12px] max-[1100px]:px-[10px]">
          <div className="title flex min-w-0 items-center gap-[9px]">
            <h1 className="text-[1.14rem] font-[680] whitespace-nowrap tracking-[-0.035em]">对话工作台</h1>
            <span className="session-title overflow-hidden border-l border-line pl-[9px] text-[0.85rem] text-ellipsis whitespace-nowrap text-muted" title={workbench.conversationTitle}>
              {workbench.conversationTitle || '新会话'}
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={hasRight ? '收起报告' : '打开报告'}
            aria-pressed={hasRight}
            onClick={() => workbench.setRightOpen(!hasRight)}
            disabled={!workbench.report && artifacts.length === 0}
            title={workbench.report || artifacts.length ? undefined : '本会话暂无报告/产物'}
          >
            <Icon name="panel" />
          </Button>
        </header>

        <MessageList api={workbench} templates={templates} />

        <Composer
          running={workbench.running != null}
          onSend={(text, opts) => void workbench.send(text, opts)}
          onCancel={() => void workbench.cancel()}
        />
      </section>

      {hasRight ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整对话面板宽度"
            aria-valuemin={30}
            aria-valuemax={70}
            aria-valuenow={width}
            tabIndex={0}
            className="divider cursor-col-resize touch-none rounded-[4px] outline-offset-[-2px] hover:bg-[var(--divider-hover)] focus-visible:bg-[var(--divider-hover)]"
            onPointerDown={onDividerPointerDown}
            onPointerMove={onDividerPointerMove}
            onPointerUp={() => {
              draggingRef.current = false
            }}
            onKeyDown={onDividerKeyDown}
          />
          <section aria-label="研究报告" className="report min-h-0 min-w-0 overflow-auto rounded-panel border border-line bg-paper max-[630px]:flex-none">
            <div className="sticky top-0 z-2 flex items-center justify-between gap-[8px] border-b border-line bg-paper px-[16px] py-[10px]">
              <Tabs value={tab} onValueChange={(v) => setTab(v as 'report' | 'artifacts')}>
                <TabsList>
                  <TabsTrigger value="report">报告</TabsTrigger>
                  <TabsTrigger value="artifacts">产物</TabsTrigger>
                </TabsList>
              </Tabs>
              <Button
                variant="ghost"
                size="icon"
                aria-label="收起报告面板"
                onClick={() => workbench.setRightOpen(false)}
              >
                <Icon name="close" />
              </Button>
            </div>

            {tab === 'report' ? (
              workbench.report ? (
                <RunReport
                  key={workbench.report.runId}
                  runId={workbench.report.runId}
                  title={workbench.report.title}
                  onClose={() => workbench.setRightOpen(false)}
                />
              ) : (
                <Empty title="暂无报告" description="对话中发起回测或因子分析后，报告会显示在这里。" />
              )
            ) : artifacts.length ? (
              <div className="grid gap-1.5 p-3">
                {artifacts.map((row) => (
                  <button
                    key={row.partId}
                    type="button"
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] border border-line bg-paper px-3 py-2.5 text-left hover:bg-soft"
                    onClick={() => {
                      if (row.kind === 'run' && row.runId) {
                        workbench.openReport({
                          runId: row.runId,
                          title: row.title,
                          kind: row.runId.startsWith('fr') ? 'factor_analysis' : 'backtest',
                        })
                        setTab('report')
                      } else if (row.entry) {
                        navigate(row.entry)
                      }
                    }}
                  >
                    <Icon
                      name={row.kind === 'strategy' ? 'layers' : row.kind === 'factor' ? 'bars' : 'file'}
                      className="text-accent"
                    />
                    <span className="min-w-0 flex-1">
                      <b className="block truncate">{row.title}</b>
                      <small className="block text-muted tnum">{row.subtitle}</small>
                    </span>
                    {row.status ? (
                      <Badge tone={row.status === 'succeeded' ? 'good' : row.status === 'failed' ? 'bad' : 'accent'}>
                        {runStatus(row.status).label}
                      </Badge>
                    ) : null}
                    <Icon name="right" size={14} className="text-muted" />
                  </button>
                ))}
              </div>
            ) : (
              <Empty title="暂无产物" description="对话中生成的策略、因子与报告会汇总在这里。" />
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
