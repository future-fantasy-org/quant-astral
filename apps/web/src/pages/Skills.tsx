import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MessageSquarePlus, Sparkles } from 'lucide-react'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import type { Page, QuantSkill } from '@/types/api'
import { PageHeader } from '@/components/PageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyPane, ErrorPane, SkeletonCards } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'

export default function SkillsPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState<QuantSkill[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [q, setQ] = useState('')

  useEffect(() => {
    api
      .get<Page<QuantSkill>>('/quant-skills', { offset: 0, limit: 50, q: q || undefined })
      .then((p) => setItems(p.items))
      .catch(setError)
  }, [q])

  const useSkill = (skill: QuantSkill) => {
    useApp.getState().setActiveConversation(null)
    useApp.getState().setComposerSeed(`/${skill.name} `)
    toast.info(`已将「${skill.name}」带入新会话，可补充问题后发送`)
    navigate('/')
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader
        title="QuantSkill"
        description="将常用的研究步骤带入对话：选择技能后可继续补充问题再发送。"
        actions={
          <div className="relative w-56">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索技能"
              aria-label="搜索技能"
              className="h-8.5 w-full rounded-lg border border-line bg-surface px-2.5 text-[13px]"
            />
          </div>
        }
      />
      {error ? (
        <ErrorPane error={error} onRetry={() => { setItems(null); api.get<Page<QuantSkill>>('/quant-skills', { offset: 0, limit: 50 }).then((p) => setItems(p.items)).catch(setError) }} />
      ) : items == null ? (
        <SkeletonCards />
      ) : items.length === 0 ? (
        <EmptyPane title={q ? '没有匹配的技能' : '技能目录为空'} hint="技能由平台内置提供，当前环境暂未注册" />
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((skill) => (
            <article key={skill.id} className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4">
              <div className="min-w-0">
                <h2 className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
                  <Sparkles size={14} className="text-accent" />
                  {skill.name}
                </h2>
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{skill.description}</p>
              </div>
              {skill.inputs?.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {skill.inputs.map((input) => (
                    <Badge key={input.key} variant="outline">{input.label}</Badge>
                  ))}
                </div>
              )}
              <div>
                <Button variant="default" size="sm" onClick={() => useSkill(skill)}>
                  <MessageSquarePlus size={13} /> 带入对话
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
