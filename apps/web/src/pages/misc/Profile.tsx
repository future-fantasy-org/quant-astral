/*
 * 个人中心 —— 对齐 prototype/sol-6.2/app.js pages.profile：
 * .profile-mark 方块 Mark 头像 + 账号名（store.user.username）+ 数据范围说明
 * + 查看算力 / 偏好设置 + 退出登录（store.logout → /login）。
 * 本页无远端数据（全部来自 store），无需 loading/error 态。
 */
import { useNavigate } from 'react-router-dom'
import { Mark } from '@/lib/icons'
import { useAppStore } from '@/store/app'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

export default function ProfilePage() {
  const navigate = useNavigate()
  const user = useAppStore((s) => s.user)

  const logout = () => {
    useAppStore.getState().logout()
    navigate('/login', { replace: true })
  }

  return (
    <article className="page h-full overflow-auto rounded-panel border border-line bg-paper">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-[25px] pt-[23px] pb-[19px]">
        <div>
          <h1>个人中心</h1>
          <p className="mt-1 text-muted">演示账户</p>
        </div>
      </header>

      <div className="grid gap-3.5 px-[25px] py-[21px]">
        <Card className="grid max-w-[560px] gap-3.5 self-start">
          <div className="flex flex-wrap items-center gap-2">
            <span className="grid h-[45px] w-[45px] place-items-center rounded-[12px] bg-tint text-accent">
              <Mark size={32} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate">{user?.username ?? 'QuantAstral 研究员'}</h2>
              <p className="text-muted">本地示例账户</p>
            </div>
          </div>
          <p>数据范围包括 A 股、ETF 和期货示例。仿真盘使用虚拟资金。</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => navigate('/credits')}>查看算力</Button>
            <Button onClick={() => navigate('/settings')}>偏好设置</Button>
            <Button variant="danger" className="ml-auto" onClick={logout}>
              退出登录
            </Button>
          </div>
        </Card>
      </div>
    </article>
  )
}
