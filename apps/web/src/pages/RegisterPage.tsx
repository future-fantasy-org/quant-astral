/** 注册页：用户名/邮箱/密码校验，成功后引导登录（注册不自动登录）。 */
import { FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { registerUser, login } from "../state/auth";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function RegisterPage() {
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const validate = () => {
    const errs: Record<string, string> = {};
    if (username.length < 4 || username.length > 32)
      errs.username = "用户名长度需为 4-32 个字符";
    if (!EMAIL_RE.test(email)) errs.email = "邮箱格式不正确";
    if (password.length < 8) errs.password = "密码长度至少 8 位";
    if (confirm !== password) errs.confirm = "两次输入的密码不一致";
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!validate()) return;
    setBusy(true);
    try {
      await registerUser(username.trim(), email.trim(), password);
      // 注册成功：直接登录换取 token（login() 写入 localStorage qa_token）
      await login(email.trim(), password);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "注册失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell" data-testid="register-page">
      <form className="auth-card" onSubmit={(e) => void onSubmit(e)} noValidate>
        <div className="brand">
          <span className="brand__logo">qa</span>
          <span className="brand__name">quant astral</span>
        </div>
        <div className="auth-title">创建账号</div>
        <div className="auth-field">
          <label htmlFor="reg-username">用户名（4-32 字符）</label>
          <input
            id="reg-username"
            data-testid="register-username"
            className={fieldErrors.username ? "is-error" : ""}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          {fieldErrors.username && <span className="auth-error">{fieldErrors.username}</span>}
        </div>
        <div className="auth-field">
          <label htmlFor="reg-email">邮箱</label>
          <input
            id="reg-email"
            data-testid="register-email"
            className={fieldErrors.email ? "is-error" : ""}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
          />
          {fieldErrors.email && <span className="auth-error">{fieldErrors.email}</span>}
        </div>
        <div className="auth-field">
          <label htmlFor="reg-password">密码（至少 8 位）</label>
          <input
            id="reg-password"
            data-testid="register-password"
            type="password"
            className={fieldErrors.password ? "is-error" : ""}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          {fieldErrors.password && <span className="auth-error">{fieldErrors.password}</span>}
        </div>
        <div className="auth-field">
          <label htmlFor="reg-confirm">确认密码</label>
          <input
            id="reg-confirm"
            data-testid="register-confirm"
            type="password"
            className={fieldErrors.confirm ? "is-error" : ""}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
          />
          {fieldErrors.confirm && <span className="auth-error">{fieldErrors.confirm}</span>}
        </div>
        {error && (
          <div className="auth-error" data-testid="register-error" role="alert">
            {error}
          </div>
        )}
        <div className="auth-actions">
          <button type="submit" data-testid="register-submit" disabled={busy}>
            {busy ? "注册中…" : "注册"}
          </button>
        </div>
        <div className="auth-alt">
          已有账号？<Link to="/login">登录</Link>
        </div>
      </form>
    </div>
  );
}
