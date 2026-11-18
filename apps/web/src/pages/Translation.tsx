import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileCode2, Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { Field, Select } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'

const EXAMPLE = `def initialize(context):
    context.symbol = "510300"

def handle_data(context, data):
    price = data[context.symbol].close
    avg = data[context.symbol].ma(20)
    order_target_percent(context.symbol, 0.8 if price > avg else 0)`

/** 契约 source_platform: auto | tbqy | vnpy | mt5 */
const SOURCES: { value: string; label: string }[] = [
  { value: 'auto', label: '自动识别' },
  { value: 'tbqy', label: '聚宽（TBQY）' },
  { value: 'vnpy', label: 'VN.Py / 米筐' },
  { value: 'mt5', label: 'MetaTrader 5' },
]

export default function TranslationPage() {
  const navigate = useNavigate()
  const [source, setSource] = useState('auto')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const submit = async () => {
    const trimmed = code.trim()
    if (trimmed.split('\n').filter((x) => x.trim()).length < 2) {
      setError('请补充初始化与交易规则（至少两行有效代码）。')
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const res = await api.post<{ conversation_id: string; run_id: string }>('/chat/translate', {
        source_platform: source,
        code: trimmed,
      })
      toast.success('已提交转写，正在新会话中分析策略意图')
      useApp.getState().setActiveConversation(res.conversation_id)
      navigate('/')
    } catch (e) {
      setError((e as Error).message)
      toast.error((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader title="策略翻译" description="导入外部策略代码，在对话中核对交易意图后再生成策略草稿。" />
      <div className="max-w-3xl rounded-2xl border border-line bg-surface p-5">
        <div className="grid gap-4">
          <Field label="来源平台">
            <Select value={source} onChange={(e) => setSource(e.target.value)} className="w-64">
              {SOURCES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-1.5">
            <label htmlFor="translate-code" className="text-[13px] font-medium text-ink">策略源代码</label>
            <textarea
              id="translate-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              rows={12}
              spellCheck={false}
              placeholder="粘贴初始化、选股和交易规则"
              className="w-full resize-y rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-[1.65] text-ink outline-none focus:border-accent/60"
            />
          </div>
          {error && (
            <p role="alert" className="rounded-lg bg-down-bg px-3 py-2 text-xs leading-relaxed text-down">
              {error}
            </p>
          )}
          <p className="text-xs leading-relaxed text-muted">
            转写会创建新会话；源码不足时会向你追问缺失的生命周期与交易逻辑。生成结果先回到草稿状态，请核对数据口径与下单时点，通过校验并回测后再入库。
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setSource('tbqy')
                setCode(EXAMPLE)
                setError('')
              }}
            >
              <FileCode2 size={14} /> 填入示例
            </Button>
            <Button variant="default" onClick={() => void submit()} disabled={submitting}>
              {submitting && <Loader2 className="animate-spin" />}
              在对话中分析
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
