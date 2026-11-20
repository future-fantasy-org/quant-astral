/*
 * QuantSkill 技能目录 —— 对齐 prototype/sol-6.2/desk.js pages.skills：
 * page-head（标题/说明/返回工作台）+ page-body grid 技能卡（名称/说明/参数提示/添加到对话）。
 * 数据：GET /quant-skills?q&offset&limit（信封分页）；「添加到对话」预填 '/技能名 ' 并跳工作台。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { Icon } from '@/lib/icons'
import { useAppStore } from '@/store/app'
import type { Page, QuantSkill } from '@/types/api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'

const PAGE_SIZE = 12

/** 参数提示行：原型卡片第三块（metric）的现实对应 = 输入参数清单 */
function inputsLine(skill: QuantSkill): string {
  if (!skill.inputs?.length) return '无需参数，直接带入对话。'
  return `参数：${skill.inputs.map((i) => i.label || i.key).join('、')}`
}

export default function SkillsPage() {
  const navigate = useNavigate()
  const setActiveConversation = useAppStore((s) => s.setActiveConversation)
  const seedComposer = useAppStore((s) => s.seedComposer)

  const [keyword, setKeyword] = useState('')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<QuantSkill[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const reqId = useRef(0)

  // 搜索防抖：q 变更回到第一页
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(keyword.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [keyword])

  const load = useCallback(
    async (q: string, offset: number) => {
      const id = ++reqId.current
      offset === 0 ? setLoading(true) : setLoadingMore(true)
      setError(null)
      try {
        const data = await api.get<Page<QuantSkill>>('/quant-skills', {
          q,
          offset,
          limit: PAGE_SIZE,
        })
        if (id !== reqId.current) return
        setItems((prev) => (offset === 0 ? data.items : [...prev, ...data.items]))
        setTotal(data.total)
        setHasMore(data.has_more)
      } catch (err) {
        if (id !== reqId.current) return
        setError(err as Error)
      } finally {
        if (id === reqId.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [],
  )

  useEffect(() => {
    void load(query, 0)
  }, [load, query])

  /** 带入对话：新会话 + 预填 '/技能名 '（工作台输入器随即打开技能检索） */
  const addToConversation = (skill: QuantSkill) => {
    setActiveConversation(null)
    seedComposer(`/${skill.name} `)
    navigate('/')
  }

  return (
    <article className="page h-full overflow-auto rounded-panel border border-line bg-paper">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-[25px] pt-[23px] pb-[19px]">
        <div>
          <h1>QuantSkill</h1>
          <p className="mt-1 text-muted">将常用的研究步骤带入对话。</p>
        </div>
        <div className="row flex flex-wrap items-center gap-2">
          <Button onClick={() => navigate('/')}>返回工作台</Button>
        </div>
      </header>

      <div className="grid gap-3.5 px-[25px] py-[21px]">
        <div className="relative max-w-[340px]">
          <Icon
            name="search"
            size={15}
            className="pointer-events-none absolute top-1/2 left-[11px] -translate-y-1/2 text-muted"
          />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索技能名称或说明"
            aria-label="搜索技能"
            className="pl-8"
          />
        </div>

        {loading ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3.5">
            {Array.from({ length: 6 }).map((_, i) => (
              <Card key={i} className="grid gap-3.5">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-8 w-28" />
              </Card>
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-2 px-3.5 py-10 text-center text-muted">
            <h3 className="text-ink">加载失败</h3>
            <p className="text-sm">{error.message}</p>
            <Button onClick={() => void load(query, 0)}>重试</Button>
          </div>
        ) : items.length === 0 ? (
          <p className="px-3.5 py-8 text-center text-muted">
            {query ? `没有匹配「${query}」的技能` : '没有匹配的技能'}
          </p>
        ) : (
          <>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3.5">
              {items.map((skill) => (
                <Card key={skill.id} className="grid gap-3.5 self-start">
                  <div>
                    <h2>{skill.name}</h2>
                    <p className="mt-0.5 text-muted">{skill.description}</p>
                  </div>
                  <p className="text-sm">{inputsLine(skill)}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="primary" onClick={() => addToConversation(skill)}>
                      添加到对话
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
            {hasMore && (
              <div className="flex items-center justify-center gap-2">
                <Button disabled={loadingMore} onClick={() => void load(query, items.length)}>
                  {loadingMore ? '加载中…' : `加载更多（${items.length}/${total}）`}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </article>
  )
}
