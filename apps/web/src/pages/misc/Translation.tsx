/*
 * 策略翻译 —— 对齐 prototype/sol-6.2/desk.js pages.translation：
 * 来源平台 select + 源代码 textarea（.code 等宽）+ 填入示例 / 在对话中分析。
 * 提交：POST /chat/translate {source_platform: auto|tbqy|vnpy|mt5, code} → 打开该会话并跳工作台。
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/app'
import type { ChatRunResponse } from '@/types/api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select } from '@/components/ui/input'
import { Textarea } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'

/** 后端契约枚举 → 展示名（auto=自动识别；tbqy=通达信/同花顺类；vnpy=vn.py；mt5=MetaTrader 5） */
const PLATFORMS: { value: string; label: string }[] = [
  { value: 'auto', label: '自动识别' },
  { value: 'tbqy', label: '通达信/同花顺类' },
  { value: 'vnpy', label: 'vn.py' },
  { value: 'mt5', label: 'MetaTrader 5' },
]

/** 双均线演示代码 —— 原型 desk.js translationExample 逐字迁移 */
const TRANSLATION_EXAMPLE = `def initialize(context):
    context.symbol = "510300"

def handle_data(context, data):
    price = data[context.symbol].close
    avg = data[context.symbol].ma(20)
    order_target_percent(context.symbol, 0.8 if price > avg else 0)`

export default function TranslationPage() {
  const navigate = useNavigate()
  const setActiveConversation = useAppStore((s) => s.setActiveConversation)
  const bumpConversations = useAppStore((s) => s.bumpConversations)

  const [platform, setPlatform] = useState('auto')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const fillExample = () => {
    setPlatform('auto')
    setCode(TRANSLATION_EXAMPLE)
    setError('')
  }

  const submit = async () => {
    const trimmed = code.trim()
    // 原型校验：少于 2 个非空行视为信息不足
    if (trimmed.split('\n').filter((line) => line.trim()).length < 2) {
      setError('请补充初始化与交易规则。')
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const data = await api.post<ChatRunResponse>('/chat/translate', {
        source_platform: platform,
        code: trimmed,
      })
      bumpConversations()
      setActiveConversation(data.conversation_id)
      toast.success('已创建转写会话')
      navigate('/')
    } catch (err) {
      setError((err as Error).message)
      toast.error((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <article className="page h-full overflow-auto rounded-panel border border-line bg-paper">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-[25px] pt-[23px] pb-[19px]">
        <div>
          <h1>策略翻译</h1>
          <p className="mt-1 text-muted">导入外部策略代码，在对话中核对交易意图。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => navigate('/')}>返回工作台</Button>
        </div>
      </header>

      <div className="grid gap-3.5 px-[25px] py-[21px]">
        <Card className="grid gap-3.5">
          <form
            className="grid gap-3.5"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <label className="grid gap-1.5 text-[0.91rem]">
              来源平台
              <Select
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                className="max-w-[280px]"
              >
                {PLATFORMS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1.5 text-[0.91rem]">
              策略源代码
              <Textarea
                className="font-mono text-[0.85rem]"
                rows={12}
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="粘贴初始化、选股和交易规则"
              />
            </label>
            <p className="min-h-5 text-sm text-muted" role="alert">
              {error}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" onClick={fillExample}>
                填入示例
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? '提交中…' : '在对话中分析'}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </article>
  )
}
