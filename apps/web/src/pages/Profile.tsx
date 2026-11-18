import { Link, useNavigate } from 'react-router-dom'
import { useApp } from '@/store/app'
import { PageHeader } from '@/components/PageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'

export default function ProfilePage() {
  const navigate = useNavigate()
  const user = useApp((s) => s.user)
  return (
    <div className="h-full overflow-y-auto p-6">
      <PageHeader title="个人中心" description="研究账户与数据权限" />
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-center gap-3.5">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-tint">
              <img src="/logo.svg" alt="" className="size-7" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-[17px] font-semibold text-ink">{user?.username ?? 'QuantAstral 研究员'}</h2>
              <p className="mt-0.5 text-[13px] text-muted">本地研究账户{user ? ` · ${user.id.slice(0, 8)}` : ''}</p>
            </div>
            <Badge variant="good">研究套餐</Badge>
          </div>
          <p className="mt-4 text-[13px] leading-relaxed text-muted">
            数据范围包括 A 股、ETF 和期货的合成示例行情（SYNTHETIC-v2）。历史回测与仿真使用虚拟资金，不接入真实交易。
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => navigate('/credits')}>查看算力</Button>
            <Button variant="outline" size="sm" onClick={() => navigate('/settings')}>偏好设置</Button>
          </div>
        </section>
        <section className="grid gap-4">
          <div className="rounded-2xl border border-line bg-surface p-4">
            <h3 className="text-[14px] font-semibold text-ink">账户权限</h3>
            <p className="mt-1 text-[13px] text-ink">策略生成、回测与因子分析</p>
            <p className="mt-0.5 text-[13px] text-muted">含参数调优与股票、期货仿真账户（每用户 ≤ 5 个）</p>
          </div>
          <div className="rounded-2xl border border-line bg-surface p-4">
            <h3 className="text-[14px] font-semibold text-ink">数据范围</h3>
            <p className="mt-1 text-[13px] text-ink">A 股 · ETF · 期货主连</p>
            <p className="mt-0.5 text-[13px] text-muted">确定性合成行情，仅供研究演示</p>
          </div>
          <div className="rounded-2xl border border-line bg-surface p-4">
            <h3 className="text-[14px] font-semibold text-ink">工作台</h3>
            <p className="mt-1 text-[13px] text-muted">在<Link to="/credits" className="mx-1 text-accent hover:underline">算力页</Link>查看额度与用量。</p>
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 text-down"
              onClick={() => {
                useApp.getState().logout()
                toast.info('已退出登录')
                navigate('/login')
              }}
            >
              退出登录
            </Button>
          </div>
        </section>
      </div>
    </div>
  )
}
