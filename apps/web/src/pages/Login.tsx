/*
 * 登录页 —— demo/demo123 预填 + 注册 tab；视觉按原型简单卡片。
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { Mark } from '@/lib/icons'
import { useAppStore } from '@/store/app'
import type { AuthResponse } from '@/types/api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/components/ui/toast'

export default function Login() {
  const navigate = useNavigate()
  const login = useAppStore((s) => s.login)
  const [tab, setTab] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('demo')
  const [password, setPassword] = useState('demo123')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const path = tab === 'login' ? '/auth/login' : '/auth/register'
      const data = await api.post<AuthResponse>(path, { username, password })
      login(data.token, data.user)
      toast.success(`欢迎回来，${data.user.username}`)
      navigate('/', { replace: true })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-dvh place-items-center bg-canvas p-4">
      <Card className="w-[min(380px,100%)] p-6 shadow-panel">
        <div className="mb-4 flex items-center gap-2.5">
          <Mark size={30} className="text-accent" />
          <h1 className="text-[1.37rem] font-bold tracking-[-0.045em]">QuantAstral</h1>
        </div>

        <Tabs value={tab} onValueChange={(v) => setTab(v as 'login' | 'register')}>
          <TabsList className="mb-4">
            <TabsTrigger value="login">登录</TabsTrigger>
            <TabsTrigger value="register">注册</TabsTrigger>
          </TabsList>
        </Tabs>

        <form className="grid gap-3" onSubmit={submit}>
          <label className="grid gap-1.5 text-[0.91rem]">
            用户名
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              autoFocus
            />
          </label>
          <label className="grid gap-1.5 text-[0.91rem]">
            密码
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={4}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-negative">
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? '请稍候…' : tab === 'login' ? '登录' : '注册并登录'}
          </Button>
          {tab === 'login' && (
            <p className="text-center text-xs text-muted">演示账号 demo / demo123</p>
          )}
        </form>
      </Card>
    </div>
  )
}
