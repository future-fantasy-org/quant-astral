import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiRequest } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { BrandLogo, Icon } from '@/components/ui/icons'
import { Badge, Button, Card, Input } from '@/components/ui/primitives'

export function LoginPage() {
  const navigate = useNavigate()
  const { setAuth, pushToast } = useAppStore()
  const isDev = import.meta.env.DEV
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState(isDev ? 'demo' : '')
  const [password, setPassword] = useState(isDev ? 'demo123' : '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) return
    setLoading(true)
    setError('')
    try {
      const path = mode === 'login' ? '/auth/login' : '/auth/register'
      const data = await apiRequest<{ token: string; user: import('@/types/api').UserInfo }>(path, {
        method: 'POST',
        body: { username: username.trim(), password },
      })
      setAuth(data.token, data.user)
      pushToast({ title: mode === 'login' ? '欢迎回到 QuantAstral' : '注册并登录成功', variant: 'success' })
      navigate('/', { replace: true })
    } catch (err: any) {
      setError(err.message || '认证失败，请检查用户名与密码')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="h-app w-full overflow-y-auto bg-background flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-[420px] flex flex-col gap-5 sm:gap-6 my-auto py-3">
        <div className="flex flex-col items-center text-center gap-2.5">
          <BrandLogo size={42} />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">QuantAstral</h1>
            <p className="text-xs tracking-[0.16em] uppercase text-muted-foreground mt-0.5">
              Conversational Quant Research Observatory
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5 mt-1">
            <Badge variant="accent">akshare 真实行情</Badge>
            <Badge variant="brass">Agnes LLM 驱动</Badge>
          </div>
        </div>

        <Card className="p-4.5 sm:p-6 shadow-md">
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-base font-semibold">{mode === 'login' ? '登录研究工作台' : '创建研究账号'}</h2>
            <button
              type="button"
              onClick={() => {
                setMode(mode === 'login' ? 'register' : 'login')
                setError('')
              }}
              className="text-xs text-primary hover:underline cursor-pointer"
            >
              {mode === 'login' ? '没有账号？注册' : '已有账号？去登录'}
            </button>
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">用户名</label>
              <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="demo" autoFocus />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">密码</label>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
            </div>

            {error && (
              <div className="rounded-lg border border-err/25 bg-err-soft px-3 py-2 text-xs text-err flex items-center gap-2">
                <Icon name="alertCircle" size={14} />
                <span>{error}</span>
              </div>
            )}

            <Button type="submit" disabled={loading} className="w-full mt-1" size="lg">
              {loading ? '正在验证...' : mode === 'login' ? '进入工作台' : '注册并进入'}
            </Button>
          </form>

          {isDev && mode === 'login' && (
            <div className="mt-4 pt-4 border-t border-border flex flex-col gap-2 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  管理员：<code className="font-mono text-foreground">admin / admin123</code>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setUsername('admin')
                    setPassword('admin123')
                    setError('')
                  }}
                  className="text-primary hover:underline cursor-pointer"
                >
                  填入管理员
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  演示用户：<code className="font-mono text-foreground">demo / demo123</code>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setUsername('demo')
                    setPassword('demo123')
                    setError('')
                  }}
                  className="text-primary hover:underline cursor-pointer"
                >
                  填入普通用户
                </button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
