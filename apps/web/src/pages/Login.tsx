import { useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { api, setAuth, ApiError } from '@/lib/api'
import { useApp } from '@/store/app'
import type { AuthResult } from '@/types/api'
import { toast } from '@/components/ui/toast'

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const token = useApp((s) => s.token)
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('demo')
  const [password, setPassword] = useState('demo123')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (token) return <Navigate to={((location.state as { from?: string })?.from) ?? '/'} replace />

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('请输入用户名和密码')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await api.post<AuthResult>(`/auth/${mode}`, { username: username.trim(), password })
      setAuth(res.token, res.user)
      useApp.getState().login(res.token, res.user)
      toast.success(mode === 'login' ? `欢迎回来，${res.user.username}` : '注册成功')
      navigate(((location.state as { from?: string })?.from) ?? '/', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '登录失败，请重试')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-bg p-4">
      {/* 背景装饰 */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute -left-40 -top-40 size-[34rem] rounded-full bg-accent/10 blur-3xl" />
        <div className="absolute -bottom-52 -right-32 size-[38rem] rounded-full bg-accent/8 blur-3xl" />
        <div className="absolute inset-0 opacity-[0.35] [background-image:radial-gradient(circle,--qa-line 1px,transparent_1px)] [background-size:28px_28px]" />
      </div>

      <div className="relative w-full max-w-[24rem]">
        <div className="mb-7 flex flex-col items-center gap-3 text-center">
          <div className="grid size-14 place-items-center rounded-2xl border border-line bg-surface shadow-panel">
            <img src="/logo.svg" alt="QuantAstral" className="size-9" />
          </div>
          <div>
            <h1 className="text-[22px] font-bold tracking-tight text-ink">
              Quant<span className="text-accent">Astral</span>
            </h1>
            <p className="mt-1 text-[13px] text-muted">对话式量化研究平台 · 想法到验证一站完成</p>
          </div>
        </div>

        <form
          onSubmit={submit}
          className="rounded-2xl border border-line bg-surface p-6 shadow-panel"
        >
          <div className="mb-5 flex rounded-xl bg-surface-3/70 p-1 text-[13px] font-medium">
            {(['login', 'register'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setMode(m); setError(null) }}
                className={`flex-1 rounded-lg py-1.5 transition-colors ${mode === m ? 'bg-surface text-accent-strong shadow-sm' : 'text-muted hover:text-ink'}`}
              >
                {m === 'login' ? '登录' : '注册'}
              </button>
            ))}
          </div>

          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="username">用户名</Label>
              <Input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" placeholder="demo" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="password">密码</Label>
              <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="••••••••" />
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-3 rounded-lg bg-down-bg px-3 py-2 text-xs leading-relaxed text-down">
              {error}
            </p>
          )}

          <Button type="submit" variant="default" size="lg" className="mt-5 w-full" disabled={loading}>
            {loading && <Loader2 className="animate-spin" />}
            {mode === 'login' ? '登录工作台' : '创建账号'}
          </Button>

          <p className="mt-4 text-center text-xs text-muted">
            开发种子账号已预填：<span className="tnum text-ink">demo / demo123</span>
          </p>
        </form>
      </div>
    </div>
  )
}
