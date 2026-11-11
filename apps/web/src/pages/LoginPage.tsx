// 登录/注册页：注册即登录（契约 §0：POST /auth/register 返回 token）
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch, ApiError } from '../lib/fetchClient';
import { authActions } from '../stores/auth';

interface AuthResp {
  token: string;
  user: { id: string; username: string };
}

export function LoginPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const resp = await apiFetch<AuthResp>(`/auth/${mode}`, {
        method: 'POST',
        body: { username, password },
        redirectOn401: false,
      });
      authActions.login(resp.token, resp.user);
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '请求失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="qa-login-page"
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background:
          'linear-gradient(135deg, var(--qa-brand) 0%, #10365c 55%, #0b2038 100%)',
        padding: 16,
      }}
    >
      <div
        className="qa-card qa-card-pad"
        style={{ width: 380, padding: 32, background: 'var(--qa-bg-elevated)' }}
      >
        <div className="qa-row" style={{ gap: 10, marginBottom: 18 }}>
          <img src="/logo.svg" alt="QuantAstral 标志" width={38} height={38} />
          <div>
            <h1 style={{ fontSize: 'var(--qa-fs-headline)' }}>QuantAstral</h1>
            <p className="qa-muted" style={{ margin: 0, fontSize: 'var(--qa-fs-caption)' }}>
              对话式量化研究工作台
            </p>
          </div>
        </div>

        <div className="qa-row" style={{ marginBottom: 16, gap: 0 }}>
          {(['login', 'register'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`qa-btn ${mode === m ? 'qa-btn--primary' : ''}`}
              style={{ borderRadius: 0, flex: 1 }}
              onClick={() => setMode(m)}
              aria-pressed={mode === m}
            >
              {m === 'login' ? '登录' : '注册'}
            </button>
          ))}
        </div>

        <form onSubmit={submit}>
          <div className="qa-field">
            <label htmlFor="login-username">用户名</label>
            <input
              id="login-username"
              className="qa-input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>
          <div className="qa-field">
            <label htmlFor="login-password">密码</label>
            <input
              id="login-password"
              className="qa-input"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
            />
          </div>
          {error && (
            <p role="alert" style={{ color: 'var(--qa-danger)', fontSize: 'var(--qa-fs-caption)', margin: '0 0 12px' }}>
              {error}
            </p>
          )}
          <button
            type="submit"
            className="qa-btn qa-btn--accent"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={busy || !username || !password}
          >
            {busy ? '提交中…' : mode === 'login' ? '登录' : '注册并登录'}
          </button>
        </form>

        <p className="qa-muted" style={{ marginTop: 16, fontSize: 'var(--qa-fs-caption)', textAlign: 'center' }}>
          演示账号：demo / demo123
        </p>
      </div>
    </div>
  );
}
